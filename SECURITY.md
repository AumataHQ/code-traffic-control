# Security policy

Please report security vulnerabilities privately. Do not open a public issue or pull request for a vulnerability.

## Private reporting

Use GitHub's private vulnerability reporting for [AumataHQ/code-traffic-control](https://github.com/AumataHQ/code-traffic-control/security/advisories/new). Include a description of the issue, its impact, steps to reproduce, and any suggested mitigation. Share only the minimum information needed to investigate; do not include real credentials, tokens, or personal data.

A project maintainer aims to acknowledge reports within 3 business days. Acknowledgment is a target, not a guarantee of a fix or a specific response time.

## Supported versions

Security fixes are applied to the latest stable release. Older releases are not supported. Please test against the latest stable release and report the version you used.

## Coordinated disclosure

Give the project time to investigate and release a fix before publishing details or a proof of concept. Reports and proposed fixes may be discussed privately with the reporter and maintainers. Please tell us if you intend to disclose publicly, or if you have disclosed elsewhere, so that a timeline can be agreed. We will credit reporters when appropriate and with their permission.

## Privacy and local trust

Treat your deployment and its data as sensitive. CTC is designed to run on a trusted local network or a private Tailscale network. Do not expose the tower to the public internet or put it behind a public proxy without an access-control layer.

The tower has no password of its own. Access is based on addresses allowed by your configuration. Viewers may answer agent questions and, where enabled, request cleanup threads; agents and machines that send reports are separate from viewers. Keep the tower's configuration, databases, backups, and any GitHub tokens private. Review [What leaves a machine](README.md#what-leaves-a-machine) before sending reports from a machine.

Only install a reporter or use setup commands from a trusted copy of this project. Report suspected credential exposure privately and revoke or rotate the affected credential immediately. Please do not test against systems or data you do not own or have permission to test.
