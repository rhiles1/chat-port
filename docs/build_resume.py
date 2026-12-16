"""Rebuild the two-page public PDF with ReportLab 4.4.10 and Windows fonts."""
import os
from datetime import datetime, timezone
from pathlib import Path

from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import letter
from reportlab.lib.utils import simpleSplit
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas

EDITION = datetime(2026, 12, 16, tzinfo=timezone.utc)
ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "frontend" / "public" / "ModelPort-Technical-Resume.pdf"
FONTS = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
APP = "https://chat.robhiles.com/"
PORTFOLIO = "https://www.robhiles.com/"

# Each entry pairs the technologies with a concrete use in this release.
APPLICATION = [
    ("Application stack", [
        ("Web client", "Angular 22.3  ·  TypeScript 6  ·  Angular CDK  ·  SCSS",
         "Standalone components use Angular signals to render each reply. Angular Router loads "
         "views on demand. CDK manages menus and focus, Lucide supplies icons, and idb stores "
         "guest chats in IndexedDB. BroadcastChannel syncs sign-out across tabs."),
        ("Java service", "Java 25  ·  Spring Boot 4.0.10  ·  Spring MVC  ·  Maven",
         "Embedded Tomcat serves the Spring MVC API on Eclipse Temurin. The ChatProvider "
         "interface gives the Java demo and the Ollama adapter a common contract for streaming "
         "and cancellation. Jackson maps JSON to Java records."),
        ("Persistence", "PostgreSQL 17.9  ·  Spring JDBC  ·  HikariCP  ·  Flyway",
         "Six Flyway migrations define accounts, conversations and request records. JdbcTemplate "
         "queries filter chats by user ID. Version checks prevent stale tabs from overwriting edits. "
         "JdbcClient records requests, and HikariCP pools database connections."),
    ]),
    ("Streaming over HTTP", [
        ("Request", "Fetch API  ·  JSON  ·  OpenAPI 3.1",
         "The browser posts JSON to /api/chat/stream. Native Fetch helpers set the CSRF token "
         "and a UUID idempotency key directly, without Angular HTTP interceptors. PostgreSQL "
         "rejects duplicate request IDs."),
        ("Response", "Server-Sent Events (SSE)  ·  Spring SseEmitter  ·  UTF-8",
         "Spring sends start and delta events followed by done or error in a text/event-stream. "
         "TextDecoder reassembles split characters. Selecting Stop sends a cancellation request, "
         "then AbortController closes the browser stream."),
    ]),
    ("Authentication and email", [
        ("Google sign-in", "Spring Security  ·  OpenID Connect  ·  OAuth 2.0  ·  PKCE",
         "After the code exchange, Spring’s NimbusJwtDecoder checks the Google ID token’s RS256 "
         "signature. The server checks issuer, audience, nonce and verified email before sign-in."),
        ("Email sign-in", "Amazon Simple Email Service (SES)  ·  Python  ·  Boto3",
         "Java creates a browser-bound six-digit code. A Python service managed by systemd reads "
         "the request from a Unix socket and sends the email through SES. Redis keeps an HMAC-SHA256 "
         "proof for ten minutes. A Lua script accepts each valid code only once."),
        ("Sessions", "Redis 8.6  ·  Spring Data Redis  ·  Cloudflare Turnstile",
         "HttpOnly cookies identify 30-minute guest sessions and 24-hour account sessions. "
         "Turnstile checks new guests and email requests. Redis Lua scripts enforce send limits."),
    ]),
]

OPERATIONS = [
    ("AWS infrastructure", [
        ("Virtual server", "Amazon EC2  ·  t3.small  ·  Amazon Linux 2023  ·  us-east-2",
         "One x86-64 instance runs the public demo with 2 vCPUs, 2 GiB of memory and an "
         "encrypted 30 GiB gp3 EBS volume. An outbound Cloudflare Tunnel reaches the host "
         "without opening inbound ports."),
        ("Containers", "Docker Engine 25  ·  Docker Compose  ·  NGINX 1.30",
         "Compose runs four containers for NGINX, Spring Boot, PostgreSQL and Redis. "
         "NGINX serves Angular and this PDF, rate-limits requests and forwards SSE without buffering."),
        ("Provisioning", "Terraform  ·  Ansible  ·  AWS IAM  ·  Parameter Store",
         "Terraform defines the network, instance, roles and storage. Ansible installs Docker and "
         "configures systemd services. The host loads encrypted secrets from Parameter Store."),
        ("Operations", "Amazon CloudWatch  ·  Amazon S3  ·  AWS Budgets",
         "CloudWatch tracks CPU and EC2 status checks. AWS Budgets monitors spending. "
         "A daily timer backs up PostgreSQL to encrypted S3 storage with a 14-day expiration "
         "policy. A restore test verified the saved records."),
    ]),
    ("Build, release and verification", [
        ("CI/CD", "GitHub Actions  ·  OpenID Connect  ·  Amazon ECR  ·  Systems Manager",
         "After tests pass on main, GitHub assumes an AWS role and publishes images to a private "
         "registry. Systems Manager deploys the exact image digests from an S3 release bundle. "
         "Failed health checks trigger a rollback attempt."),
        ("Test suite", "JUnit Jupiter  ·  Mockito  ·  Vitest  ·  Playwright  ·  Mailpit",
         "Isolated Compose tests exercise real PostgreSQL and Redis. Chromium tests cover streamed "
         "replies, cancellation, outage recovery, email codes and chat history across browsers."),
        ("Kubernetes lab", "Helm  ·  kind  ·  kubectl",
         "A disposable local Kubernetes cluster verifies the Helm chart, stream, session and database "
         "writes. The AWS host runs Docker Compose."),
    ]),
    ("Local inference", [
        ("GPU runtime", "Gemma 3 12B  ·  Ollama 0.40  ·  NVIDIA RTX 4070 Ti SUPER",
         "A Java virtual thread reads newline-delimited JSON from Ollama’s /api/chat endpoint "
         "using the JDK HTTP client. Jackson parses each update before Spring sends it as SSE. "
         "The local model uses Q4_K_M quantization and an 8,192-token context."),
    ]),
]

WIDTH, HEIGHT = letter
LEFT, RIGHT, COLUMN = 40, WIDTH - 40, 148
NAVY, TEAL, BODY, MUTED, HAIR = "#102c40", "#006b72", "#243f4c", "#49606b", "#b9cfd1"
BODY_SIZE, LEADING = 10.35, 13.65


def typeface():
    for name, filename in {
        "Text": "segoeui.ttf", "Medium": "seguisb.ttf", "Bold": "segoeuib.ttf",
        "Title": "georgiab.ttf", "Serif": "georgia.ttf",
    }.items():
        pdfmetrics.registerFont(TTFont(name, str(FONTS / filename)))


def write(c, x, y, text, font="Text", size=BODY_SIZE, color=BODY, align="left"):
    c.setFont(font, size)
    c.setFillColor(HexColor(color))
    width = pdfmetrics.stringWidth(text, font, size)
    start = x - width * {"right": 1, "center": .5, "left": 0}[align]
    if start < LEFT - 1 or start + width > RIGHT + 1:
        raise ValueError(f"Line outside page margins: {text}")
    c.drawString(start, HEIGHT - y, text)
    return width


def line(c, x, y, end, color=HAIR, weight=.65):
    c.setStrokeColor(HexColor(color))
    c.setLineWidth(weight)
    c.line(x, HEIGHT - y, end, HEIGHT - y)


def link(c, right, y, label, url, size=10):
    width = write(c, right - 13, y, label, "Medium", size, TEAL, "right")
    c.setStrokeColor(HexColor(TEAL))
    c.setLineWidth(.95)
    top = HEIGHT - y + 7
    c.line(right - 7, top - 6, right - 1, top)
    c.line(right - 6, top, right - 1, top)
    c.line(right - 1, top, right - 1, top - 5)
    c.linkURL(url, (right - width - 15, HEIGHT - y - 3, right + 1, HEIGHT - y + 11),
              relative=0, thickness=0)


def mark(c, x, y, width):
    # The two ribbons of frontend/public/mark.svg in PDF vector coordinates.
    c.saveState()
    c.translate(x, HEIGHT - y)
    c.scale(width / 58, -width / 58)
    c.translate(-3, -10)
    c.saveState()
    p = c.beginPath()
    p.moveTo(3, 48)
    p.lineTo(3, 17)
    p.curveTo(3, 11, 9.9, 7.6, 14.8, 11.2)
    for pt in [(32, 24), (41, 41), (32, 47), (17, 36), (17, 48)]:
        p.lineTo(*pt)
    p.curveTo(17, 57.33, 3, 57.33, 3, 48)
    p.close()
    c.clipPath(p, stroke=0)
    c.linearGradient(5, 51, 33, 12, [HexColor(t) for t in ("#0777af", "#10aac9", "#4ce4c8")])
    c.restoreState()
    p = c.beginPath()
    p.moveTo(32, 24)
    p.lineTo(21.5, 39.25)
    p.lineTo(32, 47)
    p.lineTo(42, 41)
    p.close()
    c.setFillColor(HexColor("#114d80"))
    c.drawPath(p, fill=1, stroke=0)
    p = c.beginPath()
    p.moveTo(32, 24)
    p.lineTo(49.2, 11.2)
    p.curveTo(54.1, 7.6, 61, 11, 61, 17)
    p.lineTo(61, 48)
    p.curveTo(61, 57.33, 47, 57.33, 47, 48)
    p.lineTo(47, 36)
    p.lineTo(32, 47)
    p.curveTo(29, 49.2, 24.9, 49.1, 22, 46.65)
    p.lineTo(17, 42.55)
    p.curveTo(19.8, 43.95, 21.6, 42.75, 23.2, 39.85)
    p.close()
    c.clipPath(p, stroke=0)
    c.linearGradient(25, 47, 53, 16, [HexColor(t) for t in ("#105aa3", "#0ca3bb", "#30dbc6")])
    c.restoreState()


def header(c, number, title):
    c.bookmarkPage(f"part{number}")
    c.addOutlineEntry(title, f"part{number}")
    mark(c, LEFT, 35, 35)
    write(c, LEFT + 44, 60, "ModelPort", "Title", 31, NAVY)
    write(c, LEFT + 45, 78, title, "Medium", 11.2, TEAL)
    link(c, RIGHT, 52, "Rob Hiles", PORTFOLIO, 11)
    link(c, RIGHT, 71, "chat.robhiles.com", APP)
    line(c, LEFT, 92, RIGHT, NAVY, 1.15)


def footer(c, number):
    line(c, LEFT, 741, RIGHT)
    write(c, LEFT, 760, f"ModelPort    /    Technical résumé    /    {EDITION:%B %Y}", "Medium", 9, MUTED)
    link(c, RIGHT - 76, 760, "Privacy notice", APP + "privacy", 9)
    write(c, RIGHT, 760, f"{number}  /  2", "Bold", 9.5, NAVY, "right")
    c.showPage()


def section(c, y, heading):
    length = write(c, LEFT, y, heading, "Serif", 16.7, NAVY)
    line(c, LEFT + length + 13, y - 5, RIGHT)


def rows(c, groups, start, bottom):
    # Measure body text before distributing the remaining height among entries.
    layout = [(heading, [(key, tools, simpleSplit(text, "Text", BODY_SIZE, RIGHT - COLUMN))
                        for key, tools, text in entries]) for heading, entries in groups]
    count = sum(len(entries) for _, entries in layout)
    height = len(layout) * 23 + sum(15.2 + (len(lines) - 1) * LEADING
                                    for _, entries in layout for _, _, lines in entries)
    gap = (bottom - start - height - 9 * (len(layout) - 1)) / (count - 1)
    print("Row spacing", round(gap, 1), "lines", [len(r[2]) for _, group in layout for r in group])
    if gap < 12:
        raise ValueError("Page too full")
    y = start
    for heading, entries in layout:
        section(c, y, heading)
        y += 23
        for key, tools, lines in entries:
            if write(c, LEFT, y, key, "Bold", 10.7, TEAL) > COLUMN - LEFT - 6:
                raise ValueError("Label too long")
            write(c, COLUMN, y, tools, "Medium", 10.8, NAVY)
            y += 15.2
            for i, text in enumerate(lines):
                if i:
                    y += LEADING
                write(c, COLUMN, y, text)
            y += gap
        y += 9


def build():
    typeface()
    os.environ["SOURCE_DATE_EPOCH"] = str(int(EDITION.timestamp()))
    c = Canvas(str(OUTPUT), pagesize=letter, pageCompression=1, invariant=1, lang="en-US")
    c.setTitle("ModelPort | Technical résumé")
    c.setAuthor("Rob Hiles")
    c.setSubject("Full-stack chat application, streaming API and AWS infrastructure")
    c.setCreator("ModelPort")
    c.setKeywords("Angular, Java, Spring Boot, SSE, PostgreSQL, Redis, Docker, AWS, Terraform, Ansible")
    c.setViewerPreference("DisplayDocTitle", "true")

    header(c, 1, "Full-stack chat application")
    intro = ("ModelPort streams replies in the browser and syncs signed-in conversations across devices. "
             "The AWS demo streams a fixed Java greeting. The local build runs Gemma 3 12B through Ollama.")
    lines = simpleSplit(intro, "Text", 11.3, RIGHT - LEFT)
    for i, text in enumerate(lines):
        write(c, LEFT, 114 + 15 * i, text, "Text", 11.3)
    rows(c, APPLICATION, 144 + (len(lines) - 1) * 15, 718)
    footer(c, 1)

    header(c, 2, "Infrastructure and delivery")
    rows(c, OPERATIONS, 123, 661)
    line(c, LEFT, 679, RIGHT)
    write(c, LEFT, 697, "First visible text", "Bold", 10.7, TEAL)
    write(c, COLUMN, 697, "60.17 s cold     /     330 ms and 366 ms warm", "Medium", 11.5, NAVY)
    note = ("Chrome on Windows recorded the time to first text for three local replies. PostgreSQL "
            "confirmed all five requests in the run, including a cancellation and the next reply.")
    lines = simpleSplit(note, "Text", 10, RIGHT - COLUMN)
    if len(lines) > 2:
        raise ValueError("Benchmark overlaps footer")
    for i, text in enumerate(lines):
        write(c, COLUMN, 712 + i * 13, text, "Text", 10)
    footer(c, 2)
    c.save()


if __name__ == "__main__":
    build()
