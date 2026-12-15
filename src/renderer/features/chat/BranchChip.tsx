import * as Popover from '@radix-ui/react-popover';
import { Check, ChevronRight, GitBranch, Plus, Search, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import type { GitBranchRef, RuntimeState } from '../../../shared/contracts/ipc';
import { validBranchName } from '../../../shared/gitBranchName';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { HostReadStatus } from '../../components/HostReadStatus';
import { AppTooltip } from '../../components/AppTooltip';
import { MiddleEllipsis } from '../../components/MiddleEllipsis';
import { getDesktopApiOptional, getFateApi } from '../../platform/api';
import { SkinGlyph, useSkinComponents } from '../../skins/SkinProvider';
import { useRuntimeStore } from '../../stores/runtimeStore';
import { useUiStore } from '../../stores/uiStore';
import { messageOf, useWorkspaceStore } from '../../stores/workspaceStore';

export function BranchChip({ locked }: { locked: boolean }) {
  const { Symbol } = useSkinComponents();
  const { git, branches, branchesLoading, branchesFailed } = useWorkspaceStore(useShallow((state) => ({ git: state.git, branches: state.branches, branchesLoading: state.branchesLoading, branchesFailed: state.branchesFailed })));
  const loadBranches = useWorkspaceStore((state) => state.loadBranches);
  const refreshGit = useWorkspaceStore((state) => state.refreshGit);
  const switchBranch = useWorkspaceStore((state) => state.switchBranch);
  const setRuntime = useRuntimeStore((state) => state.setRuntime);
  const showToast = useUiStore((state) => state.showToast);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState<GitBranchRef | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const filterInput = useRef<HTMLInputElement>(null);
  const deleteOption = useRef<HTMLButtonElement | null>(null);
  if (!git?.repository) return null;
  const branch = git.branch || 'HEAD';
  const filter = query.trim();
  const dirty = git.changes.length > 0 || git.truncated;
  const busyOrLoading = busy || branchesLoading || branchesFailed;
  const visible = branches.filter((ref) => !filter || ref.name.toLowerCase().includes(filter.toLowerCase())
    || ref.upstream?.toLowerCase().includes(filter.toLowerCase()));
  const exact = branches.some((ref) => ref.name === filter);
  const remoteMatch = visible.some((ref) => ref.kind === 'remote' && ref.upstream === filter);
  const validName = validBranchName(filter);
  const run = async (work: () => Promise<string>) => {
    setBusy(true);
    try {
      const message = await work();
      setOpen(false);
      showToast({ kind: 'success', title: 'Branch changed', message });
    } catch (error) {
      showToast({ kind: 'error', title: 'Branch change failed', message: messageOf(error) });
    } finally {
      setBusy(false);
    }
  };
  const openWorktree = async (open: () => Promise<RuntimeState>, opened: string) => {
    const previousProject = useRuntimeStore.getState().runtime.project?.path;
    const next = await open();
    setRuntime(next);
    return next.project?.path === previousProject ? 'Worktree unchanged' : opened;
  };
  const pick = (ref: GitBranchRef) => run(async () => {
    if (ref.worktreePath) return openWorktree(() => getFateApi().switchGitWorktree(ref.worktreePath!,
      { branch: ref.name, reviewId: ref.reviewId }), `Opened the ${ref.name} worktree`);
    if (dirty) {
      const desktop = getDesktopApiOptional();
      if (!desktop?.openBranchWorktree || !ref.reviewId) throw new Error('Branch worktrees are unavailable.');
      return openWorktree(() => desktop.openBranchWorktree(ref.name, ref.reviewId!), `Opened ${ref.name} in a new worktree · changes stay on ${branch}`);
    }
    return `Switched to ${(await switchBranch({ name: ref.name, ...(ref.reviewId && { reviewId: ref.reviewId }) })).branch || 'HEAD'}`;
  });
  const create = () => run(async () => `Created ${(await switchBranch({ name: filter, create: true })).branch}`);
  const remove = async (ref: GitBranchRef) => {
    const desktop = getDesktopApiOptional();
    if (!desktop?.deleteGitBranch || !ref.reviewId || locked) return;
    setDeleteError(null);
    setBusy(true);
    try {
      const previousProject = useRuntimeStore.getState().runtime.project?.path;
      const next = await desktop.deleteGitBranch(ref.name, ref.reviewId);
      setRuntime(next);
      setConfirmingDelete(null);
      const projectChanged = next.project?.path !== previousProject;
      if (ref.current && !projectChanged) {
        showToast({ kind: 'info', title: 'Branch kept', message: 'The worktree change was cancelled.' });
        return;
      }
      if (projectChanged) setOpen(false);
      else {
        await refreshGit();
        await loadBranches();
      }
      showToast({ kind: 'success', title: 'Branch deleted', message: ref.worktreePath || ref.current ? `Deleted ${ref.name} and its worktree` : `Deleted ${ref.name}` });
    } catch (error) {
      setDeleteError(messageOf(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Popover.Root open={open} onOpenChange={(next) => {
      if (confirmingDelete) return;
      setOpen(next);
      if (next) { setQuery(''); void loadBranches(); }
    }}>
      <AppTooltip content={`${locked ? 'Branch fixed · ask Pi to switch' : 'Switch branch'} · ${branch}`}>
        <Popover.Trigger asChild>
          <button className="composer-branch" type="button" aria-label={`Branch: ${branch}`} aria-haspopup="dialog" data-locked={locked || undefined}>
            <Symbol text="›"><ChevronRight className="composer-crumb" size={12} aria-hidden="true" /></Symbol>
            <MiddleEllipsis className="icon-label" value={branch} />
          </button>
        </Popover.Trigger>
      </AppTooltip>
      <Popover.Portal>
        <Popover.Content className="context-picker branch-popover" role="dialog" aria-label="Branch" side="top" align="start" sideOffset={4} collisionPadding={12}
          onOpenAutoFocus={(event) => { event.preventDefault(); filterInput.current?.focus(); }}
          onEscapeKeyDown={(event) => { if (confirmingDelete) event.preventDefault(); }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
            const options = [filterInput.current, ...event.currentTarget.querySelectorAll<HTMLButtonElement>('.branch-pick:enabled')];
            const index = options.findIndex((element) => event.target === element);
            if (index < 0) return;
            event.preventDefault();
            options[(index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length]?.focus();
          }}>
          <label className="context-picker-search"><Search size={14} aria-hidden="true" /><input ref={filterInput} aria-label="Filter branches" placeholder="Filter branches" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
          {branchesFailed ? <HostReadStatus label="branches" status="error" retry={() => {
            filterInput.current?.focus(); void loadBranches();
          }} /> : branchesLoading ? <HostReadStatus label="branches" status="loading" />
            : <span className="branch-mode">{locked ? 'Branch fixed for this chat' : dirty ? 'Open in a new worktree' : 'Switch branch now'}</span>}
          {!busyOrLoading && visible.length === 0 && (locked || !filter)
            && <span className="branch-mode" role="status">{filter ? 'No matching branches' : 'No branches yet'}</span>}
          {visible.map((ref) => (
            <div className="branch-option" key={`${ref.kind}:${ref.name}:${ref.upstream ?? ''}`}>
              <button className="branch-pick" type="button" aria-current={ref.current || undefined} disabled={locked || busyOrLoading || ref.current} onClick={() => void pick(ref)}>
                <GitBranch size={13} aria-hidden="true" />
                <span><strong title={ref.name}><MiddleEllipsis value={ref.name} />{ref.kind === 'remote' && <em>remote</em>}{ref.worktreePath && <em>open worktree</em>}</strong>{(ref.worktreePath || ref.upstream) && <small title={ref.worktreePath ?? ref.upstream ?? undefined}><MiddleEllipsis value={ref.worktreePath ?? ref.upstream ?? ''} /></small>}</span>
                {ref.current && <SkinGlyph text="ok"><Check size={13} className="context-picker-check" aria-hidden="true" /></SkinGlyph>}
              </button>
              {ref.kind === 'local' && !ref.primaryWorktree && ref.reviewId && !locked && (
                <button className="branch-delete" type="button" aria-label={`Delete ${ref.name}`} disabled={busyOrLoading} onClick={(event) => {
                  deleteOption.current = event.currentTarget;
                  setDeleteError(null);
                  setConfirmingDelete(ref);
                }}>
                  <SkinGlyph text="del"><Trash2 size={12} aria-hidden="true" /></SkinGlyph>
                </button>
              )}
            </div>
          ))}
          {!locked && !busyOrLoading && filter && !exact && (
            <button className="branch-pick" type="button" disabled={busy || !validName} onClick={() => void create()}>
              <Plus size={13} aria-hidden="true" />
              <span><strong>{remoteMatch ? 'Create local' : 'Create'} "{filter}" and switch</strong>{!validName && <small>Invalid name</small>}</span>
            </button>
          )}
          {confirmingDelete && <ConfirmDialog title={`Delete ${confirmingDelete.name}?`}
            message={confirmingDelete.worktreePath || confirmingDelete.current
              ? 'Removes the worktree and its ignored files. Unmerged commits can be lost.'
              : 'Unmerged commits can be lost.'}
            busy={busy} confirmDisabled={locked || busyOrLoading} error={deleteError}
            returnFocusTo={deleteOption.current} fallbackFocusTo={filterInput.current} confirmLabel="Delete branch"
            onCancel={() => setConfirmingDelete(null)} onConfirm={() => void remove(confirmingDelete)} />}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
