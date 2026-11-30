# Organization internal network allowlist

Outbound HTTP destinations are blocked when they resolve to private, loopback,
link-local, carrier-grade NAT, metadata, or reserved addresses. Public DNS names
are resolved for each request and the connection uses the checked address;
redirect targets receive the same checks.

An organization can reach a private service only when a `SUPER_ADMIN` adds its
exact hostname or IP address to that organization's `internalNetworkAllowlist`
field using `PUT /api/v1/admin/orgs/:orgId`. The field defaults to an empty
array. Entries are exact host matches (no wildcards or CIDR ranges), and a
private hostname is still DNS-resolved and pinned for each request. This setting
does not allow the cloud metadata address `169.254.169.254`.

Keep this list as small as possible and review it whenever an internal service
changes address or ownership. Do not add broad public domains: an allowlisted
hostname may resolve to an internal address by design.
