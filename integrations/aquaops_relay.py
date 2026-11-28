#!/usr/bin/env python3
"""Run an AquaOps SMTP or HTTP relay, or ingest a trusted gateway's RFC 822 message."""

import argparse
import hashlib
import json
import os
import re
import smtplib
import ssl
import sys
import time
from email import policy
from email.message import EmailMessage
from email.parser import BytesParser
from email.utils import formatdate
from urllib.error import HTTPError
from urllib.parse import quote, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, _request, _file, _code, _message, _headers, _new_url):
        return None


HTTP = build_opener(NoRedirects())
LOOPBACK = {"localhost", "127.0.0.1", "::1"}
MAX_EMAIL = 2 * 1024 * 1024
CHANNELS = ("email", "external_crm", "webhook")


def setting(name, default=""):
    value = os.environ.get(name, default).strip()
    if not value:
        raise ValueError(f"Set {name}.")
    return value


def endpoint(name):
    value = setting(name)
    url = urlsplit(value)
    local_http = url.scheme == "http" and url.hostname in LOOPBACK
    if (
        not url.hostname or not (url.scheme == "https" or local_http)
        or url.username or url.password or url.query or url.fragment
    ):
        raise ValueError(f"{name} must use HTTPS or loopback HTTP.")
    return value.rstrip("/")


def request(url, headers, body=None):
    if body is not None:
        headers = {**headers, "Content-Type": "application/json"}
    payload = json.dumps(body).encode() if body is not None else None
    with HTTP.open(Request(url, data=payload, headers=headers), timeout=8) as response:
        return response.read(128 * 1024)


def valid_mailbox(value):
    return bool(re.fullmatch(r"[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}", value))


class MailTransport:
    def __init__(self):
        self.host = setting("AQUAOPS_SMTP_HOST")
        self.mode = setting("AQUAOPS_SMTP_SECURITY", "starttls")
        self.sender = setting("AQUAOPS_SMTP_FROM")
        if not valid_mailbox(self.sender):
            raise ValueError("AQUAOPS_SMTP_FROM must be a simple email address.")
        if self.mode not in ("starttls", "tls", "local") or (self.mode == "local" and self.host not in LOOPBACK):
            raise ValueError("Use starttls or tls. Plain SMTP is only allowed on loopback.")
        self.port = int(os.environ.get("AQUAOPS_SMTP_PORT", { "starttls": "587", "tls": "465", "local": "1025" }[self.mode]))
        self.user = os.environ.get("AQUAOPS_SMTP_USER", "")
        self.password = os.environ.get("AQUAOPS_SMTP_PASSWORD", "")
        if bool(self.user) != bool(self.password) or (self.user and self.mode == "local"):
            raise ValueError("SMTP authentication requires both credentials and TLS.")
        self.context = ssl.create_default_context()

    def open(self):
        if self.mode == "tls":
            client = smtplib.SMTP_SSL(self.host, self.port, context=self.context, timeout=5)
        else:
            client = smtplib.SMTP(self.host, self.port, timeout=5)
        try:
            if self.mode == "starttls":
                client.ehlo()
                client.starttls(context=self.context)
                client.ehlo()
            if self.user:
                client.login(self.user, self.password)
            return client
        except Exception:
            client.close()
            raise

    def check(self):
        client = self.open()
        try:
            code, _ = client.noop()
            if code != 250:
                raise ValueError("SMTP did not confirm readiness.")
        finally:
            client.close()

    def deliver(self, item):
        mailbox = item["externalThreadId"]
        if not valid_mailbox(mailbox):
            return "failed", ""
        message = EmailMessage()
        message["From"] = self.sender
        message["To"] = mailbox
        message["Date"] = formatdate(usegmt=True)
        message["Subject"] = "Reply from your water utility"
        message_id = f'<aquaops-{item["id"]}@{self.sender.split("@")[1]}>'
        message["Message-ID"] = message_id
        message.set_content(item["text"])
        client = None
        try:
            client = self.open()
            refused = client.send_message(message, self.sender, [mailbox])
            if refused:
                return ("retry" if refused[mailbox][0] < 500 else "failed"), ""
        except smtplib.SMTPRecipientsRefused as exc:
            return ("retry" if exc.recipients[mailbox][0] < 500 else "failed"), ""
        except smtplib.SMTPResponseException as exc:
            return ("retry" if exc.smtp_code < 500 else "failed"), ""
        except (OSError, smtplib.SMTPException):
            return "retry", ""
        finally:
            # Failure to close the socket cannot undo an SMTP 250 acknowledgement.
            if client is not None:
                client.close()
        return "sent", message_id


class WebhookTransport:
    def __init__(self):
        self.url = endpoint("AQUAOPS_RELAY_TARGET")
        self.token = setting("AQUAOPS_RELAY_TARGET_TOKEN")

    def deliver(self, item):
        data = {field: item[field] for field in ("id", "threadId", "externalThreadId", "text")}
        try:
            request(self.url, {"Authorization": "Bearer " + self.token, "Idempotency-Key": item["id"]}, data)
        except HTTPError as exc:
            retry = exc.code in (408, 429) or exc.code >= 500
            return ("retry" if retry else "failed"), ""
        except OSError:
            return "retry", ""
        return "sent", item["id"]


def ingest_message(receiver, headers, stream):
    raw = stream.read(MAX_EMAIL + 1)
    if len(raw) > MAX_EMAIL:
        raise ValueError("Email exceeds the 2 MiB input limit.")
    message = BytesParser(policy=policy.default).parsebytes(raw)
    from_header = message.get("From")
    addresses = from_header.addresses if from_header else ()
    sender = addresses[0] if len(addresses) == 1 else None
    if sender is None or len(sender.addr_spec) > 120 or not valid_mailbox(sender.addr_spec):
        raise ValueError("Email must have one valid From address.")
    identity = sender.addr_spec
    message_id = str(message.get("Message-ID", "")).strip()
    event_key = (identity + "\0" + message_id).encode() if message_id else raw
    plain = message.get_body(preferencelist=("plain",))
    subject = str(message.get("Subject", "")).strip()
    body = plain.get_content().strip() if plain else ""
    if not isinstance(body, str) or not (subject or body):
        raise ValueError("Email must have a subject or a plain-text message.")
    text = "\n\n".join(part for part in (subject, body) if part)
    result = json.loads(request(receiver, headers, {
        "eventId": hashlib.sha256(event_key).hexdigest(),
        "threadId": identity, "senderName": (sender.display_name.strip() or identity)[:120], "text": text[:4000]
    }))
    print("Email already queued." if result.get("duplicate") else "Email received.")


def relay_once(receiver, headers, transport):
    leased = json.loads(request(receiver + "/outbox/claim", headers, {"limit": 1}))
    if not leased["items"]:
        return False
    item = leased["items"][0]
    result, remote_id = transport.deliver(item)
    request(receiver + "/outbox/" + quote(item["id"], safe="") + "/settle", headers, {
        "lease": item["lease"], "result": result, "remoteId": remote_id
    })
    print("Relay delivery result: " + result, flush=True)
    return True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=("check", "once", "run", "ingest"))
    parser.add_argument("channel", choices=CHANNELS)
    arguments = parser.parse_args()
    slug = setting("AQUAOPS_RELAY_ORG")
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{2,48}", slug):
        raise ValueError("AQUAOPS_RELAY_ORG must be the organization slug.")
    receiver = endpoint("AQUAOPS_RELAY_API") + f"/api/webhooks/comm/{slug}/{arguments.channel}"
    headers = {"X-AquaOps-Webhook-Secret": setting("AQUAOPS_RELAY_SECRET")}
    if arguments.command == "ingest":
        if arguments.channel != "email":
            raise ValueError("Message-file intake requires the email channel.")
        ingest_message(receiver, headers, sys.stdin.buffer)
        return
    transport = MailTransport() if arguments.channel == "email" else WebhookTransport()
    if arguments.command == "check":
        request(receiver + "/outbox/status", headers)
        if isinstance(transport, MailTransport):
            transport.check()
            print("AquaOps relay access and SMTP connection verified.")
        else:
            print("AquaOps relay access verified. Run one synthetic reply to test downstream acceptance.")
        return
    if arguments.command == "once":
        relay_once(receiver, headers, transport)
        return
    while True:
        try:
            if not relay_once(receiver, headers, transport):
                time.sleep(4)
        except HTTPError as exc:
            if exc.code in (401, 403, 404):
                raise
            print("Relay request failed (HTTP " + str(exc.code) + "). Will retry.", file=sys.stderr)
            time.sleep(10)
        except (OSError, ValueError):
            print("Relay could not complete a request. Will retry.", file=sys.stderr)
            time.sleep(10)


if __name__ == "__main__":
    try:
        main()
    except HTTPError as error:
        print(f"HTTP {error.code}. Check relay access and configuration.", file=sys.stderr)
        sys.exit(1)
    except ValueError as error:
        print(str(error), file=sys.stderr)
        sys.exit(1)
    except (OSError, smtplib.SMTPException):
        print("Connection failed. Check host, port, TLS and credentials.", file=sys.stderr)
        sys.exit(1)
