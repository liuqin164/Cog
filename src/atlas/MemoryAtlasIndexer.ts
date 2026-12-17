import type Database from 'bun:sqlite';
import type { EventStore } from '../store/EventStore.js';
import type { MemoryAtlasStore } from '../store/MemoryAtlasStore.js';
import { MEMORY_ATLAS_PROJECTION_NAME, MEMORY_ATLAS_PROJECTION_SCHEMA_VERSION } from '../store/MemoryAtlasStore.js';
import { backfillAtlasDocuments } from '../migrations/MigrationUtils.js';
import { installAtlasProjectionDirtyTriggersV3 } from '../migrations/v3_7_4/FinalRuntimeGuards.js';
import { ActionFrameExtractor } from './ActionFrameExtractor.js';
import { GraphCurator } from './GraphCurator.js';
import type { MemoryFrameStore } from '../store/MemoryFrameStore.js';
import { MemoryFrameProjector } from './MemoryFrameProjector.js';
import { DEFAULT_TAXONOMY, type MemoryTaxonomy } from '../config/MemoryTaxonomy.js';

export class MemoryAtlasIndexer {
  private readonly actions: ActionFrameExtractor;
  private readonly curator: GraphCurator;
  private readonly frameProjector?: MemoryFrameProjector;
  constructor(private db: Database, eventStore: EventStore, private store: MemoryAtlasStore, private readonly frameStore?: MemoryFrameStore, taxonomy: MemoryTaxonomy = DEFAULT_TAXONOMY) {
    installAtlasProjectionDirtyTriggersV3(db);
    this.actions = new ActionFrameExtractor(db, eventStore, store);
    this.curator = new GraphCurator(db, eventStore, store, taxonomy);
    if (frameStore) this.frameProjector = new MemoryFrameProjector(db, frameStore, store, eventStore.getProjectTimeZone(), (projectId, place, at) => this.curator.placeSuppressed(projectId, place, at));
  }
  placeSuppressionTrace(projectId: string): Array<{ sourceEventId: string; windowFrom: number; windowTo: number }> {
    return this.curator.placeSuppressionTrace(projectId);
  }
  rebuild(options: { projectId?: string; frameMode?: 'full' | 'repair' } = {}): { documents: number; actions: number; curatedEpisodes: number; facetEdges: number; reviewNeeded: number } {
    const projectId = options.projectId;
    const repair = options.frameMode === 'repair';
    const keepFrameDocuments = repair ? ` AND COALESCE(json_extract(metadata_json, '$.projection'), '') <> 'memory_atlas.frame.v2'` : '';
    let actions = 0;
    let curatedEpisodes = 0;
    let facetEdges = 0;
    let reviewNeeded = 0;
    try {
      this.store.deferFts(() => this.db.transaction(() => {
      const ftsExists = Boolean(this.db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name='memory_atlas_fts'`).get());
      if (ftsExists) {
        if (projectId !== undefined) this.db.prepare(`DELETE FROM memory_atlas_fts WHERE project_id=? AND node_id IN (SELECT node_id FROM memory_atlas_documents WHERE project_id=?${keepFrameDocuments})`).run(projectId, projectId);
        else this.db.exec(`DELETE FROM memory_atlas_fts WHERE node_id IN (SELECT node_id FROM memory_atlas_documents WHERE 1${keepFrameDocuments});`);
      }
      if (projectId !== undefined) {
        this.db.prepare(`DELETE FROM memory_atlas_documents WHERE project_id=? AND node_type IN ('project','entity','topic','issue','session','thread','memoryKind','actionKind','cluster','episode','raw_event','belief','time','alias','relation')${keepFrameDocuments}`).run(projectId);
      } else {
        this.db.exec(`DELETE FROM memory_atlas_documents WHERE node_type IN ('project','entity','topic','issue','session','thread','memoryKind','actionKind','cluster','episode','raw_event','belief','time','alias','relation')${keepFrameDocuments};`);
      }
      backfillAtlasDocuments(this.db, projectId);
      actions = this.actions.rebuild(projectId);
      const projects = projectId !== undefined
        ? [projectId]
        : this.store.listKnownProjectIds();
      for (const id of projects) {
        const result = this.curator.rebuild(id);
        curatedEpisodes += result.episodeCount;
        facetEdges += result.facetEdgeCount;
        reviewNeeded += result.reviewNeeded;
      }
      if (this.frameProjector) for (const id of projects) {
        const frameIds = repair && this.frameStore ? this.frameStore.listRepairFrames({ projectId: id }).ids : undefined;
        const result = frameIds
          ? this.frameProjector.repair(id, frameIds, Date.now(), { canonicalDocumentsRebuilt: true })
          : this.frameProjector.rebuild(id, Date.now(), { canonicalDocumentsRebuilt: true });
        facetEdges += result.edges;
        reviewNeeded += result.needsReview;
      }
      for (const id of projects) this.store.aggregateFacetNodeSupport(id);
      for (const id of projects) {
        const nodeId = `project:${id}`;
        this.store.upsertDocument({
          id: nodeId, projectId: id, nodeType: 'project', sourceId: id, label: id || 'Projectless',
          confidence: 1, supportCount: this.store.countDocuments(id) + (this.store.getNodeIncludingInactive(nodeId, id) ? 0 : 1), status: 'active', evidenceEventIds: [],
          metadata: { projection: MEMORY_ATLAS_PROJECTION_NAME, projectionSchemaVersion: MEMORY_ATLAS_PROJECTION_SCHEMA_VERSION },
        });
      }
      for (const id of projects) this.store.refreshFtsProject(id);
      if (projectId !== undefined) {
        this.store.markProjectionClean(projectId, { actions, curatedEpisodes, facetEdges, reviewNeeded, projectionVersion: 'v2', frameSchemaVersion: 'memory_frame.v1' });
      } else {
        for (const id of projects) this.store.markProjectionClean(id, { actions, curatedEpisodes, facetEdges, reviewNeeded, projectionVersion: 'v2', frameSchemaVersion: 'memory_frame.v1' });
      }
      })());
    } catch (error) {
      this.store.markProjectionFailed(projectId ?? '__all__', error instanceof Error ? error.message : String(error));
      throw error;
    }
    return { documents: this.store.countDocuments(projectId), actions, curatedEpisodes, facetEdges, reviewNeeded };
  }

  ensureFresh(options: { projectId: string; frameMode?: 'full' | 'repair' }): { documents: number; actions: number; curatedEpisodes?: number; refreshed: boolean } {
    if (!this.store.projectionNeedsRefresh(options.projectId)) {
      return { documents: this.store.countDocuments(options.projectId), actions: 0, refreshed: false };
    }
    return { ...this.rebuild(options), refreshed: true };
  }

  projectEpisodes(projectId: string, episodeIds: string[]): { episodeCount: number; facetNodeCount: number; facetEdgeCount: number; reviewNeeded: number } {
    const bounded = Array.from(new Set(episodeIds.filter(Boolean)));
    if (!bounded.length) return { episodeCount: 0, facetNodeCount: 0, facetEdgeCount: 0, reviewNeeded: 0 };
    try {
      const result = this.db.transaction(() => this.curator.rebuildEpisodes(projectId, bounded))();
      return {
        episodeCount: result.episodeCount,
        facetNodeCount: result.facetNodeCount,
        facetEdgeCount: result.facetEdgeCount,
        reviewNeeded: result.reviewNeeded,
      };
    } catch (error) {
      this.store.markProjectionDirty(projectId, { dirtyBecause: 'incremental_projection_failed' });
      throw error;
    }
  }

  reindex(options: { projectId: string; eventId?: string; episodeId?: string }): { projectId: string; episodeIds: string[]; projectionCurrent: boolean; curatedEpisodes: number; facetEdges: number; reviewNeeded: number } {
    const episodeIds = new Set<string>();
    if (options.episodeId) episodeIds.add(options.episodeId);
    if (options.eventId) {
      const rows = this.db.prepare(`SELECT episode_id FROM memory_episode_events WHERE event_id=?`).all(options.eventId) as Array<{ episode_id: string }>;
      for (const row of rows) if (row.episode_id) episodeIds.add(row.episode_id);
    }
    const ids = Array.from(episodeIds);
    if (!ids.length) throw new Error('graph_reindex_target_not_found');
    const rebuilt = this.projectEpisodes(options.projectId, ids);
    const projectionCurrent = this.store.getProjectionState(options.projectId)?.status === 'clean';
    return {
      projectId: options.projectId,
      episodeIds: ids,
      projectionCurrent,
      curatedEpisodes: rebuilt.episodeCount,
      facetEdges: rebuilt.facetEdgeCount,
      reviewNeeded: rebuilt.reviewNeeded,
    };
  }

  ensureAllFresh(options: { frameMode?: 'full' | 'repair' } = {}): { documents: number; actions: number; refreshed: boolean; errors: Array<{ projectId: string; error: string }> } {
    let documents = 0; let actions = 0; let refreshed = false;
    const errors: Array<{ projectId: string; error: string }> = [];
    for (const projectId of this.store.listKnownProjectIds()) {
      try {
        const result = this.ensureFresh({ projectId, frameMode: options.frameMode });
        documents += result.documents; actions += result.actions; refreshed ||= result.refreshed;
      } catch (error) { errors.push({ projectId, error: error instanceof Error ? error.message : String(error) }); }
    }
    return { documents, actions, refreshed, errors };
  }
}
