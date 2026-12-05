import type { PermissionLevel } from '../../shared/contracts/ipc';

export const permissionLabels = {
  'read-only': 'Read-only',
  edit: 'Edit files',
  'full-access': 'Full access',
} as const satisfies Record<PermissionLevel, string>;

export const permissionOptions = Object.entries(permissionLabels).map(([value, label]) => ({ value, label }));
