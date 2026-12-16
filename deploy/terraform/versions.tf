terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
  backend "s3" {
    key          = "modelport/terraform.tfstate"
    region       = "us-east-2"
    encrypt      = true
    use_lockfile = true
  }
}
provider "aws" {
  region = "us-east-2"
  default_tags { tags = { Project = "modelport" } }
}
data "aws_caller_identity" "current" {}
