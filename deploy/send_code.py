"""Handle one local systemd socket connection. Only one recipient and template are allowed."""
import json
import os
import re
import sys

import boto3
from botocore.config import Config


def deliver(raw):
    data = json.loads(raw)
    address = os.environ["MODELPORT_MAIL_RECIPIENT"]
    if not address or data.get("email") != address or not re.fullmatch(r"[0-9]{6}", data["code"]):
        return False
    client = boto3.client("sesv2", region_name="us-east-2",
                          config=Config(connect_timeout=3, read_timeout=6, retries={"total_max_attempts": 1}))
    client.send_email(
        FromEmailAddress="ModelPort <signin@auth.robhiles.com>",
        Destination={"ToAddresses": [address]},
        Content={"Simple": {
            "Subject": {"Data": "Your ModelPort sign-in code"},
            "Body": {"Text": {"Data": (
                f"Your ModelPort sign-in code is {data['code']}.\n\n"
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
