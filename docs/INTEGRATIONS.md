# Communication relay setup

Use Administration → Communication Channel Providers to enable Email, External CRM or Custom Webhook. The Python worker runs beside the utility’s approved mail or customer-service infrastructure. It requires Python 3 and uses the standard library. Store service secrets in your deployment’s secret manager or private service environment.

## SMTP email

Set Email to **SMTP relay**, give it a dedicated shared secret, and configure the worker with the following values.

| Environment variable | Value |
| --- | --- |
| `AQUAOPS_RELAY_API` | AquaOps base URL over HTTPS |
| `AQUAOPS_RELAY_ORG` | Organization slug shown in Administration |
| `AQUAOPS_RELAY_SECRET` | Email provider’s shared secret |
| `AQUAOPS_SMTP_HOST` | SMTP hostname |
| `AQUAOPS_SMTP_FROM` | Utility’s approved sender mailbox |
| `AQUAOPS_SMTP_SECURITY` | `starttls` (default, port 587) or `tls` (port 465) |
| `AQUAOPS_SMTP_PORT` | Optional SMTP port |
| `AQUAOPS_SMTP_USER`, `AQUAOPS_SMTP_PASSWORD` | Optional pair of SMTP credentials |

With the service environment loaded, `python3 integrations/aquaops_relay.py check email` checks relay authorization and SMTP readiness. Deliver an approved RFC 822 message from the receiving mail gateway to `python3 integrations/aquaops_relay.py ingest email < message.eml`. Use sender-spoofing and automated-reply controls at the mail gateway before piping messages to the adapter. Intake selects the direct sender mailbox and plain text, uses the message identity for deduplication, and preserves a thread for replies to that mailbox. Email attachment import and arbitrary mailbox polling are outside this adapter.

Reply from the Communication Center and run `python3 integrations/aquaops_relay.py once email`. Use the `run` command under supervision for continuous processing. The destination SMTP server can accept a message before the relay is able to confirm the lease settlement. The relay preserves the same SMTP Message-ID across retries so the downstream operator can investigate duplicates. See the Python [SMTP transport documentation](https://docs.python.org/3/library/smtplib.html).

## CRM and generic HTTP

Set External CRM to **API relay** or Custom Webhook to **Outbound relay**. In addition to the AquaOps connection values above, set `AQUAOPS_RELAY_TARGET` to one approved HTTPS endpoint and `AQUAOPS_RELAY_TARGET_TOKEN` to its bearer token.

Run `python3 integrations/aquaops_relay.py check external_crm` to check access to the AquaOps relay. Send an approved synthetic enquiry through the [inbound relay contract](API.md#omnichannel-communications-telegram--shifts), reply from AquaOps, and run `once external_crm` to exercise the downstream service. For Custom Webhook use `webhook` in place of `external_crm`. The adapter sends the stable message ID as `Idempotency-Key` and in the JSON body. The receiver should persist this ID. A 2xx status acknowledges acceptance. HTTP 408, 429, 5xx and network errors are candidates for retry. Named vendor integrations may need a receiver that maps the generic message into their APIs.

Monitor provider health in Administration and delivery state in the relevant conversation. Correct connectivity or configuration first, then use **Retry delivery** for a failed item. Configuration checks and local SMTP and HTTP capture tests do not guarantee acceptance by a particular mail provider or CRM account.
