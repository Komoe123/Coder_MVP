import type { DbHandle } from '../db/client.js';
import { createPgVisitorsRepo, type VisitorsRepo } from './visitors.js';
import { createPgProjectsRepo, type ProjectsRepo } from './projects.js';

export interface AppRepos {
  visitors: VisitorsRepo;
  projects: ProjectsRepo;
}

export function createPgRepos(db: DbHandle): AppRepos {
  return {
    visitors: createPgVisitorsRepo(db),
    projects: createPgProjectsRepo(db),
  };
}

export type { VisitorsRepo, ProjectsRepo };
