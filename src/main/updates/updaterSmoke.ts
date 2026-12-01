import type { UpdateState } from '../../shared/contracts/ipc';

export async function runUpdaterSmoke(readState: () => Promise<UpdateState>, install: () => Promise<UpdateState>): Promise<void> {
  const state = await readState();
  if (state.status !== 'idle') throw new Error('Production updater did not start idle during smoke.');
  const after = await install();
  if (after.status !== 'idle' || after.revision !== state.revision) throw new Error('Production updater installed without a staged artifact.');
}
