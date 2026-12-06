import { z } from 'zod';
import { uuidSchema } from './requestIds';

const dnsLabel = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
export const tailscaleServeOriginSchema = z.string()
  .regex(new RegExp(`^https://${dnsLabel}\\.${dnsLabel}\\.ts\\.net(?![\\s\\S])`, 'u'),
    'Use the exact lowercase HTTPS Tailscale node origin without a port, path, or trailing dot.');

export const tailscaleServeIdentitySchema = z.object({ hostId: uuidSchema }).strict();
