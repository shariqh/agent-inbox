// The owner-scoped task store (web search design §3.2): a task belongs to the token that created
// it, so one caller's GetTask, ListTasks, CancelTask and SubscribeToTask never reach another's;
// only the last 64 finished tasks are kept (the SDK's InMemoryTaskStore cannot evict), and none
// keeps `history` (the request and every status message), so the executor reads the request's own
// message and continuations have nothing to continue.
import { TaskState, taskStateToJSON } from '@a2a-js/sdk'
import type { ListTasksRequest, ListTasksResponse, Task } from '@a2a-js/sdk'
import { RequestMalformedError } from '@a2a-js/sdk/errors'
import type { ServerCallContext, TaskStore } from '@a2a-js/sdk/server'
import { listPage, listQuery } from '../a2a-rpc.js'

const KEEP = 64
const TERMINAL = new Set([TaskState.TASK_STATE_COMPLETED, TaskState.TASK_STATE_FAILED, TaskState.TASK_STATE_CANCELED, TaskState.TASK_STATE_REJECTED])

export class OwnedTaskStore implements TaskStore {
  private readonly tasks = new Map<string, Task>()
  private owner = (context: ServerCallContext): string => `${context.user?.userName ?? ''}\n`
  private key = (id: string, context: ServerCallContext): string => `${this.owner(context)}${id}`
  async load(id: string, context: ServerCallContext): Promise<Task | undefined> {
    const task = this.tasks.get(this.key(id, context))
    return task && structuredClone(task)
  }
  async save(task: Task, context: ServerCallContext): Promise<void> {
    const key = this.key(task.id, context)
    this.tasks.delete(key)
    this.tasks.set(key, structuredClone({ ...task, history: [] }))
    const done = [...this.tasks].filter(([, t]) => t.status && TERMINAL.has(t.status.state))
    for (const [old] of done.slice(0, Math.max(0, done.length - KEEP))) this.tasks.delete(old)
  }
  /**
   * ListTasks (A2A 1.0 §3.1.4): the caller's own tasks only ("MUST return only tasks visible to the
   * authenticated client"), filtered, newest status first, one page after the cursor. The front
   * door has checked every parameter; the SDK has checked `pageSize` and `status` again. With
   * `includeArtifacts` false the artifacts are dropped, and the SDK's serialiser then omits the field.
   */
  async list(params: ListTasksRequest, context: ServerCallContext): Promise<ListTasksResponse> {
    const q = listQuery({
      ...(params.contextId ? { contextId: params.contextId } : {}),
      ...(params.status ? { status: taskStateToJSON(params.status) } : {}),
      ...(params.pageSize === undefined ? {} : { pageSize: params.pageSize }),
      ...(params.pageToken ? { pageToken: params.pageToken } : {}),
      ...(params.statusTimestampAfter === undefined ? {} : { statusTimestampAfter: params.statusTimestampAfter }),
      includeArtifacts: params.includeArtifacts === true,
    })
    if (!q) throw new RequestMalformedError('Invalid ListTasks parameters')
    const owner = this.owner(context)
    const rows = [...this.tasks].filter(([key]) => key.startsWith(owner)).map(([, t]) => ({
      id: t.id, contextId: t.contextId, state: t.status ? taskStateToJSON(t.status.state) : '', timestamp: t.status?.timestamp ?? '', value: t,
    }))
    const page = listPage(rows, q)
    return {
      tasks: page.items.map((t) => structuredClone({ ...t, history: [], artifacts: q.includeArtifacts ? t.artifacts : [] })),
      nextPageToken: page.nextPageToken, pageSize: page.pageSize, totalSize: page.totalSize,
    }
  }
}
