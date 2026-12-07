# Pair a desktop with a private HTTPS host

Private HTTPS connects a desktop to a Fate server already shared through **private Tailscale Serve**. Both devices need access to that tailnet route. Do not expose the server through Funnel. Saving a profile does not install or start anything, and a failed connection never switches to local execution or SSH.

1. On the execution host, use its ready output to get the persistent server UUID and the registered workspace UUID and generation. Verify those values and the exact `https://node.tailnet.ts.net` origin with the host operator through a trusted channel. Do not use a URL supplied by an unverified connection.
2. On the host, issue one scoped client credential per desktop and workspace. Use an existing private directory outside the project:

   ```bash
   fate-server access-key create --profile remote --workspace "/absolute/path/project" --out-file "/private/access/desktop-client.json"
   ```

3. Transfer only the client file through an approved private channel. On the desktop, keep it in an access-restricted directory outside projects and synchronized folders. Do not paste the token into chat or transfer the owner credential, bootstrap code, or SSH key.
4. Open **Settings → Hosts → Add private HTTPS host**. Enter the exact lowercase HTTPS address without a port, path, slash, query or fragment. Enter the verified server UUID and workspace UUID/generation. Choose the private client credential in the native file picker, then choose **Review and save**. Compare the destination and pins in the native approval dialog before saving. Fate keeps a private reference to the original credential file; it does not copy the token or give it to the renderer.
5. Select the saved host and explicitly connect. Fate verifies standard CA HTTPS and checks the public host UUID before opening an authenticated event connection. Before exposing the workspace, it also verifies the authenticated server identity, epoch, readiness and exact workspace pin.

The credential trust boundary is the approved TLS authority and the operator who controls its Serve configuration. The public Fate UUID is a routing check, not a cryptographic pin to the backend on the authenticated socket. The identity probe and the authenticated requests use separate TLS connections. Do not repoint a saved authority to another backend while keys are active; revoke the old keys before changing that route. Backend-bound credential delivery is a separate rollout gate.

If the credential file moves or is replaced with a different token, replace the saved profile and explicitly choose the new file. If the workspace generation changes, verify the new workspace pin with the operator before replacing the profile. To withdraw access, revoke the issued `clientId` on the execution host:

```bash
fate-server access-key revoke --profile remote --client-id CLIENT_ID
```

Deleting the desktop profile does not revoke the server credential. Disconnecting does not stop work already admitted on the host. Review uncertain commands by their original request IDs instead of sending them again.
