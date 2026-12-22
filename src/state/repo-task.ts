import { ApiError } from '../api/client.js';
import type { RepositoryDelivery } from '../api/repository-delivery.js';
import type { ChatTask, ChatTaskDetail, RepositoryOptions, RepositoryReview } from '../api/types.js';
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
        ? 'n starts an isolated copy of local HEAD. No remote or automatic commit.'
        : 'No sources enabled. Set MAESTRO_REPOSITORIES on the Maestro server.'))];
      const keep = selectId ?? a.rows[a.idx]?.id;
      selectId = undefined;
      a.rows = tasks.filter(owns).sort((a, b) => b.taskNumber - a.taskNumber).map((task) => ({
        id: task.id, data: task,
        label: sanitizeInline(`#${task.taskNumber} ${task.status} · ${task.repository!.id} @ ${task.repository!.baseCommit.slice(0, 8)}`),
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
      'chat_task.interrupted', 'pause_changed', 'computers_changed'],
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
            form(m, sanitizeInline(`New repo task · ${agent.name} / ${repositoryId}`), [
              field('prompt', 'Coding task', '', { multiline: true, hint: 'Isolated local branch · no remote · leave edits for review' }),
            ], ({ prompt }) => {
              const top = m.overlays.at(-1);
              if (top?.kind !== 'form' || !current(a)) return;
              if (!prompt.trim() || prompt.trim().length > 10_000) { top.error = 'Describe the task in 1–10,000 characters.'; return; }
              submitForm(m, ctx, () => ctx.api.startRepositoryTask(agent.id, chatId, repositoryId, prompt.trim()), (m, { task }) => {
                if (!current(a) || !owns(task)) return;
                selectId = task.id;
                reload(m, ctx, a);
                toast(m, `Repository task #${task.taskNumber} created. Enter to review.`, 'ok');
              });
            }, 'start repo task');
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
    ],
  });
}
