import { actionErrorMessage } from './actionErrorMessage';

const browserActionFallback = 'The browser action failed. Reopen the Browser workspace and try again.';

export function browserActionMessage(cause: unknown, fallback = browserActionFallback): string {
  return actionErrorMessage(cause, fallback);
}
