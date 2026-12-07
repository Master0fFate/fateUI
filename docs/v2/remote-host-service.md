# Independent Linux host service

Use the independent Linux x64 Node package. Install it on the execution host before connecting. With the SSH route, a desktop connection starts only a local tunnel. The separate [private Tailscale Serve route](#private-tailscale-serve) uses HTTPS without SSH. Neither route installs software, starts the remote server, changes service files, copies credentials, or runs root commands.

## Operator setup

Run these commands on the execution host as a normal user. Use a new server profile and a temporary project for the first check. Do not reuse a desktop provider directory.

In the first terminal:

```bash
node "/absolute/path/fate-server/dist/cli/main.js" init --profile remote --workspace "/absolute/path/project" --trust-workspace --port 47119
node "/absolute/path/fate-server/dist/cli/main.js" serve --profile remote
```

Keep that terminal open. The ready line includes the public server ID, epoch and workspace ID/generation needed by the desktop editor. In a second terminal:

```bash
node "/absolute/path/fate-server/dist/cli/main.js" doctor --profile remote
```


Configure a provider with the host-local `provider login` command while that server is running. It uses the private host owner credential and the existing Pi login lifecycle. Browser sessions and client keys cannot use the admin route. Unsupported OAuth flows must use the SDK-supported host setup; do not invent callback exchanges. Provider keys and owner credentials stay on the execution host.

Issue a separate scoped client key to an explicitly selected private file. The desktop profile uses a separately approved client reference. This work does not perform a transfer.

## Private Tailscale Serve

This opt-in route is for paired desktop clients. The same Fate service owns the runtime, workspace and sessions; do not start a second owner for the same profile. The default local API and optional SSH companion are unchanged.

1. On the execution host, use an already installed, connected Tailscale client with private Serve and HTTPS available. Read `Self.DNSName` from `tailscale status --json` for the node's full MagicDNS name, dropping its final dot if present. Check `tailscale serve status` for existing routes. Review tailnet access policy so only intended clients can reach HTTPS on the node. Do not use a port or authority already serving something else, or one with Funnel enabled. If HTTPS or Serve is unavailable, stop and have the tailnet operator review the prerequisites in the [Tailscale Serve documentation](https://tailscale.com/docs/reference/tailscale-cli/serve).
2. Start the existing Fate profile with both flags. Substitute the actual lowercase node and tailnet name, without a port, path, or trailing dot. Choose a free backend port different from the profile's main port and any provisioned companion TLS port.

   ```bash
   fate-server serve --profile remote --tailscale-serve-origin https://node.tailnet.ts.net --tailscale-serve-port 47121
   ```

   Fate binds the backend only on `127.0.0.1`. Its ready line reports `tailscaleServe.origin`, `tailscaleServe.port`, `hostId` and workspace IDs/generations. This reports local listener readiness, not tailnet reachability. If you already run Fate with `web`, the same two flags can also add the desktop route to that service; its browser UI stays on the loopback web listener.
3. In a separate terminal, explicitly start HTTPS Serve at the root using the installed CLI. Match the ready line's backend port. Do **not** target Fate's regular API/admin port or companion port. Do not use Funnel, Tailscale SSH, or router forwarding for this route.

   ```bash
   tailscale serve --https=443 http://127.0.0.1:47121
   ```

   Keep this foreground Serve command running. Check it reports **within your tailnet** and the exact `https://node.tailnet.ts.net` authority; stop if it does not. On an allowed tailnet client, `curl --fail https://node.tailnet.ts.net/api/identity` must succeed with normal certificate verification. Compare the returned `hostId` with the host's ready line before using a credential. Do not bypass certificate checks. The unauthenticated response contains only the persistent host ID.
4. On the execution host, issue one scoped client key per client using the existing owner command. Move only that key file through an approved private transfer, not by pasting it into a URL, shell argument, or chat. Approve the exact HTTPS origin, host ID, workspace ID/generation, and scoped key in the paired client. Keep the issued client ID to revoke it later.

   ```bash
   fate-server access-key create --profile remote --workspace "/absolute/path/project" --out-file "/private/client-one.key"
   fate-server access-key revoke --profile remote --client-id CLIENT_UUID
   ```

Fate checks the literal Host and supplied Origin; command POSTs and WebSocket upgrades require the exact HTTPS Origin. The route rejects cookies, browser sign-in, and owner administration. Tailnet reachability, forwarded headers, and Tailscale peer identity are not Fate authentication. The owner credential and provider credentials stay on the host. A revoked key loses ordinary client access and its live event connection.

To disable the route, stop the foreground Serve command first. If you explicitly configured a background route, remove just that mapping with `tailscale serve --https=443 http://127.0.0.1:47121 off` (use the original flags/target) and verify with `tailscale serve status`. On a planned Fate restart, omit the two opt-in flags to remove the backend listener. Disable access without deleting profiles, workspace ownership records, or session data.

## User service

Review [the example unit](../../examples/fate-server.service.example). Replace every placeholder with an absolute path. Keep the unit and profile outside registered projects. Run it under a normal user account. The example contains no secret values. Node reads the private profile files itself.

Installing or enabling the unit is a separate operator action. Do not run these steps automatically. The operator must verify actual startup, stop, restart and logout behavior on a Linux host with a user service manager. A process test alone does not establish that the service unit works.

A user service can stop when the user logs out. Survival depends on the host session and service policy. If the operator chooses a lingering user service, an administrator must review that host policy. This application does not enable it.

## Failure behavior

| Event | Expected behavior |
| --- | --- |
| Desktop disconnect or tunnel loss | Only the client and its tunnel stop. The independent server and admitted run can remain active. |
| Browser close | Its subscription and control expire. Host work can continue. |
| SIGINT or SIGTERM | Stop new admissions, request actual cancellation and flush through the existing core lifecycle. |
| Stop cannot settle | Keep the process and ownership until actual settlement. Report an incomplete stop. Do not start a competing owner. |
| Forced server kill | A stale owner record can remain. Stop all possible owners and review the record before explicit recovery. Do not delete it based only on an old PID. |
| Server restart after explicit owner recovery | Read the durable journal and existing runtime records. Show interruption or uncertainty. Do not replay old work automatically. |
| Sleep | This host cannot execute while it sleeps. A disconnected client is not proof that the host is awake. |
| Shutdown or power loss | Execution stops. Recovery needs a running host and review of uncertain effects. |
| Disk or storage failure | Refuse new unsafe admissions. Do not report existing work as canceled or completed. |

A supervisor may eventually force-kill a process that cannot stop. That is an interruption, not a clean stop. The retained lock and journal must be reviewed before another owner starts. The example refuses automatic SIGKILL; manual escalation is a separate host action.

## Required manual service gate

On the supported non-root Linux host, record Node/package version, unit bytes, user ID, original PID, restart PID, profile/checkout ownership and test-file bytes. Verify the original PID survives client disconnect and tunnel loss. Verify graceful shutdown releases only settled ownership. Verify logout policy and restart uncertainty. Preserve redacted logs. This gate remains pending when the test host has no user-service session.
