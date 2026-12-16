locals {
  account     = data.aws_caller_identity.current.account_id
  registry    = "${local.account}.dkr.ecr.us-east-2.amazonaws.com"
  oidc        = "arn:aws:iam::${local.account}:oidc-provider/token.actions.githubusercontent.com"
  repos       = [for repo in aws_ecr_repository.image : repo.arn]
  data_bucket = aws_s3_bucket.artifacts.arn
}
variable "ami" { type = string }
variable "subject" { type = string }
variable "mail_recipient" {
  description = "Single verified SES recipient for the invited email sign-in option"
  type        = string
  sensitive   = true
  validation {
    condition     = can(regex("^[a-z0-9._+-]+@[a-z0-9.-]+[.][a-z]+$", var.mail_recipient))
    error_message = "A single lowercase address is required."
  }
}
data "aws_subnet" "public" {
  default_for_az    = true
  availability_zone = "us-east-2a"
}
resource "aws_security_group" "host" {
  name   = "modelport-outbound"
  vpc_id = data.aws_subnet.public.vpc_id
  egress {
    protocol    = "-1"
    from_port   = 0
    to_port     = 0
    cidr_blocks = ["0.0.0.0/0"]
  }
}
resource "aws_s3_bucket" "artifacts" {
  bucket = "modelport-private-${local.account}-us-east-2"
}
resource "aws_s3_bucket_public_access_block" "private" {
  bucket                  = aws_s3_bucket.artifacts.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}
resource "aws_s3_bucket_versioning" "release" {
  bucket = aws_s3_bucket.artifacts.id
  versioning_configuration { status = "Enabled" }
}
resource "aws_s3_object" "host" {
  for_each    = toset(["host.yml", "release.sh", "backup.sh", "send_code.py"])
  bucket      = aws_s3_bucket.artifacts.id
  key         = "admin/${each.key}"
  source      = "../${each.key}"
  source_hash = filesha256("../${each.key}")
  depends_on  = [aws_s3_bucket_versioning.release]
}
resource "aws_ecr_repository" "image" {
  for_each             = toset(["api", "web"])
  name                 = "modelport-${each.key}"
  image_tag_mutability = "IMMUTABLE"
  image_scanning_configuration { scan_on_push = true }
}
resource "aws_ecr_lifecycle_policy" "cleanup" {
  for_each   = aws_ecr_repository.image
  repository = each.value.name
  policy     = jsonencode({ rules = [{ rulePriority = 1, description = "Retain 12 images", selection = { tagStatus = "any", countType = "imageCountMoreThan", countNumber = 12 }, action = { type = "expire" } }] })
}
resource "aws_iam_role" "host" {
  name               = "ModelPortHost"
  assume_role_policy = jsonencode({ Version = "2012-10-17", Statement = [{ Effect = "Allow", Principal = { Service = "ec2.amazonaws.com" }, Action = "sts:AssumeRole" }] })
}
resource "aws_iam_instance_profile" "host" {
  name = "ModelPortHost"
  role = aws_iam_role.host.name
}
resource "aws_iam_role_policy" "host" {
  role = aws_iam_role.host.id
  name = "ModelPortRuntime"
  policy = jsonencode({ Version = "2012-10-17", Statement = [
    { Effect = "Allow", Action = ["ssm:UpdateInstanceInformation", "ssmmessages:CreateControlChannel", "ssmmessages:CreateDataChannel", "ssmmessages:OpenControlChannel", "ssmmessages:OpenDataChannel", "ecr:GetAuthorizationToken"], Resource = "*" },
    { Effect = "Allow", Action = ["ssm:GetParameter"], Resource = [for key in ["tunnel-token", "turnstile-secret", "turnstile-sitekey", "accounts", "google"] : "arn:aws:ssm:us-east-2:${local.account}:parameter/modelport/${key}"] },
    {
      # SES in the sandbox authorizes both the domain and verified destination identity.
      # Both resources remain subject to the same exact sender/recipient conditions.
      Effect = "Allow", Action = ["ses:SendEmail"], Resource = [
        "arn:aws:ses:us-east-2:${local.account}:identity/auth.robhiles.com",
        "arn:aws:ses:us-east-2:${local.account}:identity/${var.mail_recipient}"
      ],
      Condition = {
        StringEquals                = { "ses:FromAddress" = "signin@auth.robhiles.com" },
        "ForAllValues:StringEquals" = { "ses:Recipients" = [var.mail_recipient] },
        Null                        = { "ses:Recipients" = "false" }
      }
    },
    { Effect = "Allow", Action = ["ecr:GetDownloadUrlForLayer", "ecr:BatchGetImage", "ecr:BatchCheckLayerAvailability"], Resource = local.repos },
    { Effect = "Allow", Action = ["s3:GetObject"], Resource = ["${local.data_bucket}/admin/*", "${local.data_bucket}/releases/*"] },
    { Effect = "Allow", Action = ["s3:PutObject"], Resource = "${local.data_bucket}/backups/*" }
  ] })
}
resource "aws_instance" "host" {
  ami                         = var.ami
  instance_type               = "t3.small"
  subnet_id                   = data.aws_subnet.public.id
  associate_public_ip_address = true
  vpc_security_group_ids      = [aws_security_group.host.id]
  iam_instance_profile        = aws_iam_instance_profile.host.name
  tags                        = { Name = "modelport-demo" }
  credit_specification { cpu_credits = "standard" }
  metadata_options {
    http_tokens                 = "required"
    http_put_response_hop_limit = 1
  }
  root_block_device {
    encrypted   = true
    volume_type = "gp3"
    volume_size = 30
  }
  user_data  = templatefile("bootstrap.sh.tftpl", { bucket = aws_s3_bucket.artifacts.id })
  depends_on = [aws_iam_role_policy.host, aws_s3_object.host]
  lifecycle { prevent_destroy = true }
}
resource "aws_ssm_document" "deploy" {
  name            = "ModelPortDeploy"
  document_type   = "Command"
  document_format = "JSON"
  content = jsonencode({
    schemaVersion = "2.2"
    description   = "Deploy a private immutable ModelPort release"
    parameters    = { Revision = { type = "String", allowedPattern = "^[0-9a-f]{40}$" } }
    mainSteps = [{ action = "aws:runShellScript", name = "deploy", inputs = { timeoutSeconds = "800", runCommand = [
      "set -eu",
      "export AWS_DEFAULT_REGION=us-east-2",
      "test -f /opt/modelport/host-ready",
      "aws s3 cp s3://${aws_s3_bucket.artifacts.id}/admin/release.sh /opt/modelport/release.sh --only-show-errors",
      "bash /opt/modelport/release.sh '{{ Revision }}' ${local.registry} ${aws_s3_bucket.artifacts.id}"
    ] } }]
  })
}
resource "aws_iam_role" "delivery" {
  name = "ModelPortDelivery"
  assume_role_policy = jsonencode({ Version = "2012-10-17", Statement = [{
    Effect    = "Allow", Principal = { Federated = local.oidc }, Action = "sts:AssumeRoleWithWebIdentity",
    Condition = { StringEquals = { "token.actions.githubusercontent.com:aud" = "sts.amazonaws.com", "token.actions.githubusercontent.com:sub" = var.subject } }
  }] })
}
resource "aws_iam_role_policy" "delivery" {
  name = "ModelPortDelivery"
  role = aws_iam_role.delivery.id
  policy = jsonencode({ Version = "2012-10-17", Statement = [
    { Effect = "Allow", Action = ["ecr:GetAuthorizationToken", "ssm:GetCommandInvocation"], Resource = "*" },
    { Effect = "Allow", Action = ["ecr:BatchCheckLayerAvailability", "ecr:GetDownloadUrlForLayer", "ecr:BatchGetImage", "ecr:InitiateLayerUpload", "ecr:UploadLayerPart", "ecr:CompleteLayerUpload", "ecr:PutImage", "ecr:DescribeImages"], Resource = local.repos },
    { Effect = "Allow", Action = ["s3:PutObject"], Resource = "${local.data_bucket}/releases/*" },
    { Effect = "Allow", Action = ["ssm:SendCommand"], Resource = [aws_ssm_document.deploy.arn, aws_instance.host.arn] }
  ] })
}
output "instance" { value = aws_instance.host.id }
output "role" { value = aws_iam_role.delivery.arn }
output "bucket" { value = aws_s3_bucket.artifacts.id }
