import { ApiError } from '../api/client.js';
import type { RepositoryDelivery } from '../api/repository-delivery.js';
import type { ChatTask, ChatTaskDetail, RepositoryOptions, RepositoryReview, RepositoryWorkspace } from '../api/types.js';
import { sanitize, sanitizeInline } from '../term/width.js';
import { adminOverlay, openAdmin } from './admin.js';
import { isActiveTaskStatus, openChatTasksOverlay } from './chats.js';
import { focusedBotId, selectedChatId, threadForChat, type AdminState, type Model, type Overlay } from './model.js';
import { claim, whileCurrent } from './ownership.js';
import { agentById, errText, field, form, run, submitForm, toast, type Ctx } from './update.js';

function deliveryLines({ pullRequest: pr, checks, githubRepository }: RepositoryDelivery): string[] {
  const lines = pr ? [
    `${pr.repository}#${pr.number} · ${pr.state}${pr.draft ? ' · Draft' : ''}`,
    `https://github.com/${pr.repository}/pull/${pr.number}`,
    `PR head ${pr.headCommit}`,
    `Saved snapshot · ${new Date(pr.checkedAt).toISOString()}`,
    'GitHub reports on this PR head only. Local edits may not be in the PR.',
    `Checks ${checks} (${pr.checkResults.length})${pr.incomplete ? ' · Incomplete' : ''}`,
    ...pr.checkResults.map((check) => `${check.status} · ${sanitizeInline(check.name)}`),
  ] : ['PR not linked · Checks unknown · Task completion does not mean merged.'];
  if (pr && !pr.checkResults.length) lines.push('No checks reported.');
  lines.push(githubRepository ? `p in task list · Link or refresh PR in ${githubRepository}` : 'GitHub status reads are disabled for this task.');
  return lines;
}

function reviewText({ task, steers, messages }: ChatTaskDetail, review: RepositoryReview): string {
  const repo = task.repository!;
  const lines = [
    `${repo.id} · #${task.taskNumber} ${task.status} · ${task.threadId}`,
    ...(task.worker ? [`Worker: ${task.worker.model || 'default'}${task.worker.effort ? ` · ${task.worker.effort}` : ''} · ${task.worker.source}`] : []),
    `${task.agentId} / ${task.parentThreadId}`,
    `Branch: ${repo.branch}`, `Base: ${repo.baseCommit}`, `Checkout: ${task.workspaceDir}`,
    ...deliveryLines(review),
    '', task.prompt,
  ];
  if (task.error || task.summary) lines.push('', task.error || task.summary);
  if (steers.length) {
    lines.push('', 'Feedback', ...steers.map((s) => `${s.appliedAt ? 'Applied' : 'Queued'} · ${s.content}`));
  }
  const notes = messages.filter((m) => m.meta?.kind === 'repository_review');
  if (notes.length) lines.push('', 'Review notes', ...notes.map((m) => m.content));
  lines.push('', 'Test evidence · Recent commands');
  if (!review.commands.length) lines.push('No command evidence recorded.');
  for (const cmd of review.commands) {
    const exit = cmd.exitCode === null ? `${cmd.status} · exit unknown` : `exit ${cmd.exitCode}`;
    lines.push(`${new Date(cmd.createdAt).toLocaleString()} · ${exit}`, `$ ${cmd.command}`, cmd.output);
  }
  if (review.error) lines.push('', review.error);
  if (review.changes) {
    lines.push('', `Changed files (${review.changes.length})`, ...review.changes.map((file) => `${file.status} ${file.path}`));
    if (!review.changes.length) lines.push('No changes from the base commit.');
  }
  if (review.diff) lines.push('', 'Diff', review.diff);
  if (review.truncated) lines.push('Preview truncated. Inspect the checkout for the complete diff.');
  return sanitize(lines.join('\n'));
}

type WorkspaceScreenMode =
  | { kind: 'list'; workspaces: RepositoryWorkspace[] }
  | { kind: 'registered'; workspace: RepositoryWorkspace };

type WorkspaceRowData =
  | { kind: 'workspace'; workspace: RepositoryWorkspace }
  | { kind: 'repo'; repositoryId: string; workspace: RepositoryWorkspace };

const WORKSPACES_LIST_HEAD = [
  'Allow-lists repos for all bots on this server, no restart.',
  'Normal chat is unchanged; bots touch repos only in a repo task.',
  'Isolated git worktree: source checkout untouched, cannot push.',
];

const WORKSPACES_REGISTERED_HEAD = [
  'Registered. These repos are now available to all bots.',
  'Chat is unchanged. Start a repo task to work on a repo.',
  'No restart. Isolated git worktree: source untouched, cannot push.',
];

function beginRepoTaskForRepository(
  m: Model,
  ctx: Ctx,
  target: { agentId: string; agentName: string; chatId: string },
  repositoryId: string,
  options: RepositoryOptions,
  isAlive: () => boolean,
  onCreated: (task: ChatTask) => void,
) {
  if (!isAlive() || !options.repositories.includes(repositoryId)) return;
  const modes = options.modes?.[repositoryId];
  const askPrompt = (mode?: 'clone' | 'worktree') => form(m, sanitizeInline(`New repo task · ${target.agentName} / ${repositoryId}${mode ? ` · ${mode}` : ''}`), [
    field('prompt', 'Coding task', '', { multiline: true, hint: mode === 'worktree' ? 'Worktree of the source checkout · no remote · leave edits for review' : 'Isolated local branch · no remote · leave edits for review' }),
  ], ({ prompt }) => {
    const top = m.overlays.at(-1);
    if (top?.kind !== 'form' || !isAlive()) return;
    if (!prompt.trim() || prompt.trim().length > 10_000) { top.error = 'Describe the task in 1–10,000 characters.'; return; }
    submitForm(m, ctx, () => mode
      ? ctx.api.startRepositoryTask(target.agentId, target.chatId, repositoryId, prompt.trim(), mode)
      : ctx.api.startRepositoryTask(target.agentId, target.chatId, repositoryId, prompt.trim()), (_m, { task }) => {
      if (!isAlive()) return;
      onCreated(task);
    });
  }, 'start repo task');
  if (!m.features.repositoryWorktree || !modes) return askPrompt();
  m.overlays.push({
    kind: 'picker', title: 'Checkout mode', idx: modes.default === 'worktree' ? 0 : 1,
    items: [
      { label: 'Worktree of the source checkout', value: 'worktree', hint: modes.worktree ? 'default when supported' : 'not available for this repo' },
      { label: 'Isolated clone', value: 'clone', hint: 'separate copy' },
    ],
    pick(mode) {
      if (mode === 'worktree' && !modes.worktree) return toast(m, 'This repository cannot use a worktree. Choose clone.', 'info');
      if (mode !== 'worktree' && mode !== 'clone') return;
      askPrompt(mode);
    },
  });
}

function startRepoTaskForRepo(
  m: Model,
  ctx: Ctx,
  repositoryId: string,
  isAlive: () => boolean,
  onChanged?: () => void,
) {
  const agentId = focusedBotId(m) ?? m.openId ?? m.agents[0]?.id;
  const agent = agentById(m, agentId);
  if (!agent || !agentId) { toast(m, 'Choose a bot first.'); return; }
  const chatId = selectedChatId(m, agent.id);
  run(whileCurrent(ctx, isAlive), ctx.api.repositoryOptions(agent.id, chatId), (m, options) => {
    if (!isAlive()) return;
    if (options.blocked) { toast(m, options.blocked, 'error'); return; }
    if (!options.repositories.includes(repositoryId)) {
      toast(m, `Repository ${sanitizeInline(repositoryId)} is not available for ${sanitizeInline(agent.name)}.`, 'error');
      return;
    }
    beginRepoTaskForRepository(
      m, ctx,
      { agentId: agent.id, agentName: agent.name, chatId },
      repositoryId, options,
      isAlive,
      (task) => {
        toast(m, `Repository task #${task.taskNumber} created.`, 'ok');
        onChanged?.();
      },
    );
  }, (m, e) => toast(m, errText(e), 'error'));
}

/** Capture one chat for the lifetime of this screen, including nested picker and form callbacks. */
export function openRepoTasks(m: Model, ctx: Ctx, agentId = focusedBotId(m)) {
  const agent = agentById(m, agentId);
  if (!agent || !agentId) return toast(m, 'Choose a bot first.');
  const chatId = selectedChatId(m, agentId);
  const threadId = threadForChat(agentId, chatId);
  const screen = `repo-tasks:${threadId}`;
  const server = m.conn.url;
  const owns = (task: ChatTask) => task.agentId === agentId && task.parentThreadId === threadId && !!task.repository;
  const current = (a: AdminState) => m.conn.url === server && adminOverlay(m, screen) === a && ctx.current?.() !== false;
  let options: RepositoryOptions | undefined;
  let selectId: string | undefined;

  const reload = (m: Model, ctx: Ctx, a: AdminState) => {
    if (!current(a)) return;
    const latest = claim(a, 'list');
    a.loading = true;
    const request = Promise.all([ctx.api.repositoryOptions(agent.id, chatId), ctx.api.chatTasks(agent.id, chatId)]);
    run(whileCurrent(ctx, () => current(a) && latest()), request, (_, [available, tasks]) => {
      options = available;
      a.error = undefined;
      a.loading = false;
      a.head = [sanitizeInline(available.blocked ?? (available.repositories.length
        ? (m.features.repositoryWorktree ? 'n starts a worktree or clone of local HEAD. No remote or automatic commit.' : 'n starts an isolated copy of local HEAD. No remote or automatic commit.')
        : (m.features.repositoryWorkspaces ? 'No sources yet. w registers a local repo or folder.' : 'No sources enabled. Set MAESTRO_REPOSITORIES on the Maestro server.')))];
      const keep = selectId ?? a.rows[a.idx]?.id;
      selectId = undefined;
      a.rows = tasks.filter(owns).sort((a, b) => b.taskNumber - a.taskNumber).map((task) => ({
        id: task.id, data: task,
        label: sanitizeInline(`#${task.taskNumber} ${task.status} · ${task.repository!.id} @ ${task.repository!.baseCommit.slice(0, 8)}${task.repository!.mode ? ` · ${task.repository!.mode}` : ''}`),
        detail: sanitizeInline(task.prompt),
        tone: task.awaitingHuman !== 'none' ? 'warn' : task.status === 'error' ? 'err' : undefined,
      }));
      a.idx = keep ? a.rows.findIndex((r) => r.id === keep) : 0;
    }, (_, e) => {
      options = undefined;
      a.loading = false;
      a.head = [];
      a.rows = [];
      a.error = e instanceof ApiError && e.status === 404 ? 'Repository tasks unavailable. Check the chat and Maestro version.' : errText(e);
    });
  };

  openAdmin(m, ctx, {
    screen, title: sanitizeInline(`Repository tasks · ${agent.name} / ${chatId}`), reload,
    empty: 'No repository tasks in this chat.',
    on: ['chat_task.created', 'chat_task.updated', 'chat_task.completed', 'chat_task.failed', 'chat_task.cancelled',
      'chat_task.interrupted', 'pause_changed', 'computers_changed', 'repositories_changed'],
    keys: [
      { keys: ['n'], label: 'n new', run(m, ctx, _, a) {
        if (!options || !current(a)) return;
        if (options.blocked) return toast(m, options.blocked, 'error');
        if (!options.repositories.length) return toast(m, 'No local repositories configured.');
        m.overlays.push({
          kind: 'picker', title: 'Choose a local repository', idx: 0,
          items: options.repositories.map((id) => ({ label: sanitizeInline(id), value: id, hint: 'committed HEAD' })),
          pick(repositoryId) {
            if (!current(a) || !options?.repositories.includes(repositoryId)) return;
            beginRepoTaskForRepository(
              m, ctx,
              { agentId: agent.id, agentName: agent.name, chatId },
              repositoryId, options,
              () => current(a),
              (task) => {
                if (!owns(task)) return;
                selectId = task.id;
                reload(m, ctx, a);
                toast(m, `Repository task #${task.taskNumber} created. Enter to review.`, 'ok');
              },
            );
          },
        });
      } },
      { keys: ['enter'], label: 'enter review', needsRow: true, run(m, ctx, row, a) {
        const selected: ChatTask = row!.data;
        const view: Extract<Overlay, { kind: 'detail' }> = {
          kind: 'detail', title: `Review #${selected.taskNumber} · ${sanitizeInline(selected.title)}`, scroll: 0, text: 'Reading local changes…',
        };
        m.overlays.push(view);
        const request = Promise.all([ctx.api.chatTaskDetail(agent.id, chatId, selected.id), ctx.api.repositoryReview(agent.id, chatId, selected.id)]);
        run(whileCurrent(ctx, () => current(a) && m.overlays.includes(view)), request, (_, [detail, review]) => {
          view.text = owns(detail.task) && detail.task.id === selected.id && review.taskId === selected.id
            ? reviewText(detail, review) : 'Task changed. Close and refresh.';
        }, (_, e) => { view.text = sanitize(errText(e)); });
      } },
      { keys: ['p'], label: 'p PR', needsRow: true, run(m, ctx, row, a) {
        const task: ChatTask = row!.data;
        if (!current(a) || !owns(task)) return;
        const view: Extract<Overlay, { kind: 'detail' }> = {
          kind: 'detail', title: `GitHub PR · Task #${task.taskNumber}`, scroll: 0, text: 'Reading saved PR status…',
        };
        m.overlays.push(view);
        const owned = whileCurrent(ctx, () => current(a) && m.overlays.at(-1) === view);
        run(owned, ctx.api.repositoryDelivery(agent.id, chatId, task.id), (m, delivery) => {
          if (delivery.taskId !== task.id) { view.text = 'Task changed. Close and refresh.'; return; }
          const target = delivery.githubRepository;
          if (!target) { view.text = sanitize(deliveryLines(delivery).join('\n')); return; }
          const linked = delivery.pullRequest?.number;
          m.overlays.pop();
          form(m, sanitizeInline(`GitHub · Task #${task.taskNumber} · ${target}`), [
            field('number', 'PR number', linked ? String(linked) : '', {
              hint: linked ? `Enter refreshes #${linked}. A different number replaces the link.` : 'Read from GitHub · no push or merge',
            }),
          ], ({ number }) => {
            const dialog = m.overlays.at(-1);
            if (dialog?.kind !== 'form' || !current(a)) return;
            if (!/^[1-9]\d{0,9}$/.test(number) || Number(number) > 2_147_483_647) {
              dialog.error = 'Enter a positive PR number, not a URL.';
              return;
            }
            submitForm(m, ctx, () => ctx.api.refreshRepositoryPR(agent.id, chatId, task.id, Number(number)), (m, next) => {
              if (!current(a)) return;
              view.text = next.taskId === task.id && next.pullRequest?.repository === target && next.pullRequest.number === Number(number)
                ? sanitize(deliveryLines(next).join('\n')) : 'Task or PR changed. Close and refresh.';
              m.overlays.push(view);
            });
          }, linked ? 'refresh or replace PR' : 'link PR');
        }, (_, e) => { view.text = sanitize(errText(e)); });
      } },
      { keys: ['s'], label: 's feedback', needsRow: true, run(m, ctx, row, a) {
        const task: ChatTask = row!.data;
        const active = isActiveTaskStatus(task.status);
        form(m, sanitizeInline(`${active ? 'Steer' : 'Review note'} #${task.taskNumber} · ${task.title}`), [
          field('content', 'Review feedback', '', { multiline: true, hint: active ? 'Guide this active task' : 'Save a note without restarting the bot' }),
        ], ({ content }) => {
          const top = m.overlays.at(-1);
          if (top?.kind !== 'form' || !current(a)) return;
          if (!content.trim()) { top.error = 'Enter feedback.'; return; }
          const save = () => active
            ? ctx.api.steerChatTask(agent.id, chatId, task.id, content.trim(), 'steer')
            : ctx.api.saveRepositoryNote(agent.id, chatId, task.id, content.trim());
          submitForm(m, ctx, save, (m) => {
            toast(m, `${active ? 'Feedback queued' : 'Review note saved'} for #${task.taskNumber}.`, 'ok');
            reload(m, ctx, a);
          });
        }, active ? 'steer' : 'save note');
      } },
      { keys: ['t'], label: 't task', needsRow: true, run(m, ctx, row) {
        if (selectedChatId(m, agent.id) !== chatId) return toast(m, 'Chat changed. Reopen repository tasks.');
        openChatTasksOverlay(m, ctx, row!.id, agent.id);
      } },
      { keys: ['w'], label: 'w workspaces', run(m, ctx) {
        openRepositoryWorkspaces(m, ctx, () => { const screenAdmin = adminOverlay(m, screen); if (screenAdmin) reload(m, ctx, screenAdmin); });
      } },
      { keys: ['c'], label: 'c cleanup', needsRow: true, run(m, ctx, row, a) {
        const task: ChatTask = row!.data;
        if (!current(a) || !owns(task)) return;
        if (!m.features.repositoryWorktree) return toast(m, 'Worktree cleanup needs a newer Maestro.', 'info');
        if (task.repository?.mode !== 'worktree') return toast(m, 'Cleanup is for finished worktree tasks.', 'info');
        if (task.status === 'queued' || task.status === 'running') return toast(m, 'Wait until the task finishes.', 'info');
        run(whileCurrent(ctx, () => current(a)), ctx.api.cleanupRepositoryTask(agent.id, chatId, task.id), (m, r) => {
          toast(m, r?.removed ? `Removed the worktree for #${task.taskNumber}.` : `Worktree for #${task.taskNumber} was already gone.`, 'ok');
          reload(m, ctx, a);
        }, (m, e) => toast(m, errText(e), 'error'));
      } },
    ],
  });
}

export function openRepositoryWorkspaces(m: Model, ctx: Ctx, onChanged?: () => void) {
  if (!m.features.repositoryWorkspaces) {
    toast(m, 'Workspace registration needs a newer Maestro.', 'info');
    return;
  }
  const server = m.conn.url;
  let mode: WorkspaceScreenMode = { kind: 'list', workspaces: [] };
  const isAlive = (a: AdminState) => m.conn.url === server && adminOverlay(m, 'repository-workspaces') === a && ctx.current?.() !== false;

  const openRegisterForm = (m: Model, ctx: Ctx, a: AdminState) => {
    form(m, 'Register a repo or folder', [field('path', 'Absolute path', '', { hint: 'a git repo, or a parent folder of repos' })], ({ path }) => {
      const top = m.overlays.at(-1);
      if (top?.kind !== 'form' || !isAlive(a)) return;
      if (!path.trim().startsWith('/')) { top.error = 'Use an absolute path.'; return; }
      submitForm(m, ctx, () => ctx.api.registerRepositoryWorkspace(path.trim()), (m, res) => {
        if (!isAlive(a)) return;
        if (res?.workspace) {
          a.loading = false;
          a.error = undefined;
          applyMode(a, { kind: 'registered', workspace: res.workspace });
          toast(m, 'Registered. These repos are now available to all bots.', 'ok');
          onChanged?.();
          return;
        }
        toast(m, 'Registered. These repos are now available to all bots.', 'ok');
        reload(m, ctx, a);
        onChanged?.();
      });
    }, 'register');
  };

  const listKeys: AdminState['keys'] = [
    { keys: ['enter'], label: 'enter Start repo task', needsRow: true, run(m, ctx, row, a) {
      const data = row!.data as WorkspaceRowData;
      if (data.kind !== 'workspace') return;
      const repos = data.workspace.repositories;
      if (!repos.length) return toast(m, 'No git repositories discovered in this workspace.', 'info');
      if (repos.length === 1) return startRepoTaskForRepo(m, ctx, repos[0].id, () => isAlive(a), onChanged);
      m.overlays.push({
        kind: 'picker',
        title: 'Start repo task',
        idx: 0,
        items: repos.map((repo) => ({
          label: sanitizeInline(repo.name || repo.id),
          value: repo.id,
          hint: sanitizeInline(repo.name && repo.name !== repo.id ? repo.id : 'Start repo task'),
        })),
        pick(repositoryId) {
          if (!isAlive(a)) return;
          startRepoTaskForRepo(m, ctx, repositoryId, () => isAlive(a), onChanged);
        },
      });
    } },
    { keys: ['n'], label: 'n register', run(m, ctx, _r, a) { openRegisterForm(m, ctx, a); } },
    { keys: ['d', 'x'], label: 'd remove', needsRow: true, run(m, ctx, row, a) {
      run(whileCurrent(ctx, () => isAlive(a)), ctx.api.removeRepositoryWorkspace(row!.id), (m) => {
        toast(m, 'Registration removed. Folders stay on disk.', 'ok');
        reload(m, ctx, a);
        onChanged?.();
      }, (m, e) => toast(m, errText(e), 'error'));
    } },
  ];

  const registeredKeys: AdminState['keys'] = [
    { keys: ['enter'], label: 'enter Start repo task', needsRow: true, run(m, ctx, row, a) {
      const data = row!.data as WorkspaceRowData;
      if (data.kind !== 'repo') return;
      startRepoTaskForRepo(m, ctx, data.repositoryId, () => isAlive(a), onChanged);
    } },
    { keys: ['n'], label: 'n register', run(m, ctx, _r, a) { openRegisterForm(m, ctx, a); } },
    { keys: ['b'], label: 'b all', run(m, ctx, _r, a) {
      applyMode(a, { kind: 'list', workspaces: [] });
      reload(m, ctx, a);
    } },
    { keys: ['d', 'x'], label: 'd remove', run(m, ctx, _r, a) {
      if (mode.kind !== 'registered') return;
      const wsId = mode.workspace.id;
      run(whileCurrent(ctx, () => isAlive(a)), ctx.api.removeRepositoryWorkspace(wsId), (m) => {
        toast(m, 'Registration removed. Folders stay on disk.', 'ok');
        applyMode(a, { kind: 'list', workspaces: [] });
        reload(m, ctx, a);
        onChanged?.();
      }, (m, e) => toast(m, errText(e), 'error'));
    } },
  ];

  const applyMode = (a: AdminState, next: WorkspaceScreenMode) => {
    const sameKind = mode.kind === next.kind;
    const keepId = sameKind ? a.rows[a.idx]?.id : undefined;
    mode = next;
    a.title = 'Repository workspaces';
    if (next.kind === 'list') {
      a.head = WORKSPACES_LIST_HEAD;
      a.empty = 'No registered workspaces. n registers a repo or a folder of projects.';
      a.rows = next.workspaces.map((w) => ({
        id: w.id,
        label: sanitizeInline(`${w.kind === 'folder' ? 'Folder' : 'Repo'} · ${w.path}`),
        detail: sanitizeInline(w.repositories.map((x) => x.id).join(', ') || 'No git repos found'),
        data: { kind: 'workspace', workspace: w } satisfies WorkspaceRowData,
      }));
      a.keys = listKeys;
    } else {
      const ws = next.workspace;
      a.head = [...WORKSPACES_REGISTERED_HEAD, sanitizeInline(`Path: ${ws.path}`)];
      a.empty = 'No git repositories found in this path.';
      a.rows = ws.repositories.map((repo) => ({
        id: `repo:${repo.id}`,
        label: sanitizeInline(repo.name || repo.id),
        detail: sanitizeInline(repo.name && repo.name !== repo.id ? `${repo.id} · Start repo task` : 'Start repo task'),
        data: { kind: 'repo', repositoryId: repo.id, workspace: ws } satisfies WorkspaceRowData,
      }));
      a.keys = registeredKeys;
    }
    const at = keepId ? a.rows.findIndex((r) => r.id === keepId) : -1;
    a.idx = at >= 0 ? at : 0;
  };

  const reload = (m: Model, ctx: Ctx, a: AdminState) => {
    if (!isAlive(a)) return;
    const latest = claim(a, 'workspaces');
    a.loading = true;
    run(whileCurrent(ctx, () => isAlive(a) && latest()), ctx.api.repositoryWorkspaces(), (_m, r: { workspaces?: RepositoryWorkspace[] }) => {
      const workspaces = r.workspaces ?? [];
      a.loading = false;
      a.error = undefined;
      if (mode.kind === 'registered') {
        const targetId = mode.workspace.id;
        const refreshed = workspaces.find((w) => w.id === targetId);
        if (refreshed) {
          applyMode(a, { kind: 'registered', workspace: refreshed });
          return;
        }
      }
      applyMode(a, { kind: 'list', workspaces });
    }, (_m, e) => {
      a.loading = false;
      a.rows = [];
      a.error = errText(e);
    });
  };

  openAdmin(m, ctx, {
    screen: 'repository-workspaces',
    title: 'Repository workspaces',
    head: WORKSPACES_LIST_HEAD,
    empty: 'No registered workspaces. n registers a repo or a folder of projects.',
    on: ['repositories_changed'],
    keys: listKeys,
    reload,
  });
}
