import { createHash } from 'crypto';
export class HashUtils {
  static sha256(content: string): string {
    return createHash('sha256').update(content).digest('hex');
  }
  static computeSelfHash(
    content: string,
    timestamp: number,
    spatialCoords: [number, number, number]
  ): string {
    const payload = JSON.stringify({
      content,
      T: timestamp,
      S: spatialCoords
    });
    return this.sha256(payload);
  }
  static computePrevHash(prevNeuronSelfHash: string | null): string {
    if (!prevNeuronSelfHash) {
      return this.sha256('GENESIS');
    }
    return prevNeuronSelfHash;
  }
  static verifyNeuronHash(neuron: {
    content: string;
    prev_hash: string;
    self_hash: string;
    coordinates: { T: number; S: [number, number, number] };
  }): boolean {
    const computedSelfHash = this.computeSelfHash(
      neuron.content,
      neuron.coordinates.T,
      neuron.coordinates.S
    );
    return computedSelfHash === neuron.self_hash;
  }
  static computeAnchorSummary(
    neuronIds: string[],
    projectId?: string
  ): string {
    const payload = JSON.stringify({
      neuronIds: neuronIds.sort(),
      projectId,
      timestamp: Date.now()
    });
    return this.sha256(payload);
  }
}
