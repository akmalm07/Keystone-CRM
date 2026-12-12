variable "root" { type = string }
variable "additional_files" {
  type    = set(string)
  default = []
}

locals {
  files = setunion(
    toset(["Dockerfile", ".dockerignore"]),
    fileset(var.root, "backend/package*.json"),
    fileset(var.root, "backend/src/**"),
    fileset(var.root, "backend/db/**"),
    fileset(var.root, "frontend/{*.html,*.js,*.ts,*.json}"),
    fileset(var.root, "frontend/src/**"),
    fileset(var.root, "frontend/public/**"),
    var.additional_files,
  )
}

output "fingerprint" {
  value = sha256(jsonencode({ for file in local.files : file => filesha256("${var.root}/${file}") }))
}
