
import type { Neuron, NeuronMetadata, NeuronCoordinates, Synapse } from '../types/index.js';
import { HashUtils } from '../utils/hash.js';

export class NeuronFactory {
  static create(
    content: string,
    prevHash: string,
    coordinates: NeuronCoordinates,
    metadata: NeuronMetadata,
    synapses: Synapse[] = []
  ): Neuron {
    const selfHash = HashUtils.computeSelfHash(
      content,
      coordinates.T,
      coordinates.S
    );

    return {
      id: `neuron-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`,
      content,
      prev_hash: prevHash,
      self_hash: selfHash,
      coordinates,
      synapses,
      metadata
    };
  }

  static verify(neuron: Neuron): boolean {
    return HashUtils.verifyNeuronHash(neuron);
  }

  static markSuspect(neuron: Neuron): Neuron {
    return {
      ...neuron,
      metadata: {
        ...neuron.metadata,
        status: 'suspect'
      }
    };
  }

  static activate(neuron: Neuron): Neuron {
    return {
      ...neuron,
      metadata: {
        ...neuron.metadata,
        lastActivated: Date.now()
      }
    };
  }
}