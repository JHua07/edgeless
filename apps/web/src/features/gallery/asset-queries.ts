import { useQuery } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import type { Asset, DropListResponse } from '@edgeless/shared'
import { api } from '../../api'
import { dropFiltersKey, dropsKey, focusedDropKey } from '../drops/drop-state'
import type { FocusedDropState } from '../drops/drop-state'

export const assetsKey = ['assets'] as const

export function refreshDropAssets(client: QueryClient, id: string, asset: Asset | null) {
  client.setQueryData<DropListResponse>(dropsKey, current => current && ({
    ...current, items: current.items.map(drop => drop.assetId === id
      ? { ...drop, assetId: asset?.id ?? null, asset } : drop),
  }))
  client.setQueryData<FocusedDropState>(focusedDropKey, current => current?.drop?.assetId === id ? {
    ...current, drop: { ...current.drop, assetId: asset?.id ?? null, asset },
  } : current)
  void client.invalidateQueries({ queryKey: dropFiltersKey })
}

export function usePublicImageOrigin() {
  return useQuery({
    queryKey: [...assetsKey, 'origin'],
    queryFn: async ({ signal }) => (await api.assets({ limit: 1 }, signal)).publicImageOrigin,
    staleTime: 60_000,
  })
}
