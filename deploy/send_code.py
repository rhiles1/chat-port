"""Handle one local systemd socket connection. Send one sign-in code to one mailbox."""
import json
import re
import sys

import boto3
from botocore.config import Config


# Match the API's normalized mailbox format. Never accept display names,
# address lists, headers, templates or client-provided sender information.
LOCAL = re.compile(r"[a-z0-9!#$%&'*+/=?^_`{|}~.-]+")
LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")


def mailbox(address):
    if not isinstance(address, str) or len(address) > 254 or ".." in address:
        return False
    local, _, domain = address.partition("@")
    labels = domain.split(".")
    return (len(local) <= 64 and LOCAL.fullmatch(local) and local.strip(".") == local
            and len(labels) > 1 and not labels[-1].isdigit()
            and all(LABEL.fullmatch(part) for part in labels))


def deliver(raw):
    data = json.loads(raw)
    if not isinstance(data, dict) or data.keys() != {"email", "code"}:
        return False
    address, code = data["email"], data["code"]
    if not mailbox(address) or not isinstance(code, str) or not re.fullmatch(r"[0-9]{6}", code):
        return False
    client = boto3.client("sesv2", region_name="us-east-2",
                          config=Config(connect_timeout=3, read_timeout=6, retries={"total_max_attempts": 1}))
    client.send_email(
        FromEmailAddress="ModelPort <signin@auth.robhiles.com>",
        Destination={"ToAddresses": [address]},
        Content={"Simple": {
            "Subject": {"Data": "Your ModelPort sign-in code"},
            "Body": {"Text": {"Data": (
                f"Your ModelPort sign-in code is {code}.\n\n"
                "Use it in the browser where you requested it. It expires in 10 minutes. "
                "Never share this code. If you did not request it, you can ignore this email."
            )}}
        }}
    )
    return True


if __name__ == "__main__":
    try:
        body = sys.stdin.buffer.read(1025)
        ok = len(body) <= 1024 and deliver(body)
    except Exception:
        # Never include identity, credentials, code or a provider response in the journal.
        ok = False
    sys.stdout.buffer.write(b"1" if ok else b"0")
    sys.stdout.flush()
    sys.exit(0 if ok else 1)
