const messages = {
  existingProfile: 'Profile configuration already exists. Run fate-server doctor --profile NAME to check it, or use a new profile name.',
  workspaceUnavailable: 'Cannot open the workspace. Check that the path points to an existing, accessible directory.',
  workspaceMismatch: 'Workspace does not match this profile. Use the registered workspace or choose a new profile name.',
  portMismatch: 'Port does not match this profile. Omit --port to use the saved port, or choose a new profile name.',
} as const;

/** Only fixed guidance may cross the CLI boundary, even when a path or OS error is sensitive. */
export class SetupOperatorError extends Error {
  constructor(readonly code: keyof typeof messages) { super(messages[code]); }
  get operatorMessage(): string { return messages[this.code]; }
}
