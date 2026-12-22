export type CheckStatus = 'success' | 'failure' | 'pending' | 'skipped' | 'unknown';

export interface PullRequestSnapshot {
  repository: string;
  number: number;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  draft: boolean;
  headCommit: string;
  checkedAt: number;
  checkResults: { name: string; status: CheckStatus }[];
  incomplete: boolean;
}

export type RepositoryDelivery = {
  taskId: string;
  githubRepository?: string | null;
} & (
  | { pullRequest: null; checks: 'unknown' }
  | { pullRequest: PullRequestSnapshot; checks: CheckStatus }
);
