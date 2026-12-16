resource "aws_cloudwatch_metric_alarm" "host" {
  for_each = {
    StatusCheckFailed = { threshold = 0, periods = 1, stat = "Maximum" }
    CPUUtilization    = { threshold = 85, periods = 3, stat = "Average" }
  }
  alarm_name          = "ModelPort-${each.key}"
  namespace           = "AWS/EC2"
  metric_name         = each.key
  dimensions          = { InstanceId = aws_instance.host.id }
  comparison_operator = "GreaterThanThreshold"
  threshold           = each.value.threshold
  evaluation_periods  = each.value.periods
  statistic           = each.value.stat
  period              = 300
  treat_missing_data  = "missing"
}
resource "aws_budgets_budget" "project" {
  name         = "ModelPort-Monthly"
  budget_type  = "COST"
  limit_amount = "30"
  limit_unit   = "USD"
  time_unit    = "MONTHLY"
}
resource "aws_s3_bucket_lifecycle_configuration" "retention" {
  bucket     = aws_s3_bucket.artifacts.id
  depends_on = [aws_s3_bucket_versioning.release]
  rule {
    id     = "expire-database-dumps"
    status = "Enabled"
    filter { prefix = "backups/" }
    expiration { days = 14 }
    noncurrent_version_expiration { noncurrent_days = 1 }
  }
}
