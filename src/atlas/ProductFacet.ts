export type ProductFacet = 'time' | 'person' | 'place' | 'event' | 'topic' | 'state';

const PRODUCT_FACETS: Readonly<Record<string, ProductFacet>> = {
  time: 'time',
  topic: 'topic',
  entity: 'person',
  actor: 'person',
  event: 'event',
  location: 'place',
  place: 'place',
  state: 'state',
};

export function productFacetFor(type: string, value: string): ProductFacet | undefined {
  if (type === 'memoryKind') return value === 'event' ? 'event' : undefined;
  return PRODUCT_FACETS[type];
}
