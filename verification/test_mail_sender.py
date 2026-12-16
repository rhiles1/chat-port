"""Exercise the host login socket handler without AWS credentials or a network."""
import io
import json
from pathlib import Path
import runpy
import sys
import unittest
from unittest.mock import Mock, patch


class MailSenderTest(unittest.TestCase):
    handler = Path(__file__).resolve().parents[1] / "deploy" / "send_code.py"

    def setUp(self):
        self.sdk = Mock()
        self.send = self.sdk.client.return_value.send_email

    def invoke(self, message, expected=b"0"):
        inbound = io.BytesIO(message if isinstance(message, bytes) else json.dumps(message).encode())
        outbound = io.BytesIO()
        with patch.dict(sys.modules, {"boto3": self.sdk, "botocore.config": Mock()}), \
                patch.object(sys, "stdin", Mock(buffer=inbound)), \
                patch.object(sys, "stdout", Mock(buffer=outbound)), \
                patch.object(sys, "stderr", new_callable=io.StringIO) as errors, \
                self.assertRaises(SystemExit) as finished:
            runpy.run_path(str(self.handler), run_name="__main__")
        self.assertEqual(finished.exception.code, 0 if expected == b"1" else 1)
        self.assertEqual(outbound.getvalue(), expected)
        self.assertEqual(errors.getvalue(), "")

    def test_sends_one_fixed_template_to_different_mailboxes(self):
        for address in ("first+tag@example.test", "another@sub.second.test"):
            self.invoke({"email": address, "code": "010203"}, b"1")
            self.send.assert_called_once()
            kwargs = self.send.call_args.kwargs
            self.assertEqual(kwargs["FromEmailAddress"], "ModelPort <signin@auth.robhiles.com>")
            self.assertEqual(kwargs["Destination"], {"ToAddresses": [address]})
            content = kwargs["Content"]["Simple"]
            self.assertEqual(content["Subject"]["Data"], "Your ModelPort sign-in code")
            self.assertIn("010203", content["Body"]["Text"]["Data"])
            self.send.reset_mock()

    def test_rejects_multiple_recipients_bad_addresses_and_template_injection(self):
        valid = {"email": "reader@example.test", "code": "010203"}
        for value in ("a@b.test, c@d.test", "a@b.test\r\nCc: b@c.test", "Name <a@b.test>",
                      "a@@b.test", "a@-b.test", ".a@b.test", "a..b@b.test", "a@localhost",
                      "a" * 65 + "@b.test", "a@b.123", ["a@b.test"], None):
            self.invoke({**valid, "email": value})
        for code in ("12345", "1234567", "123456\n", "１２３４５６", 123456, None):
            self.invoke({**valid, "code": code})
        self.invoke({**valid, "subject": "untrusted"})
        self.invoke(b"{")
        self.invoke(json.dumps(valid).encode() + b" " * 1024)
        self.sdk.client.assert_not_called()

    def test_provider_failure_is_acknowledged_without_leaking_the_exception(self):
        self.send.side_effect = RuntimeError("sensitive provider detail")
        self.invoke({"email": "reader@example.test", "code": "010203"})
        self.send.assert_called_once()


if __name__ == "__main__":
    unittest.main()
