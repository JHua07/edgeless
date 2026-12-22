import type { Notebook, NotebookListQuery } from '@edgeless/shared'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '../../api'

export const foldersKey = ['folders'] as const
export const notebookListsKey = ['notebooks', 'list'] as const
export const notebookKey = (id: string) => ['notebooks', 'detail', id] as const

export function useFolders(enabled = true) {
  return useQuery({ queryKey: foldersKey, queryFn: ({ signal }) => api.folders(signal), enabled })
}

export function useNotebookList(filters: NotebookListQuery, enabled: boolean) {
  return useQuery({
    queryKey: [...notebookListsKey, filters],
    queryFn: ({ signal }) => api.notebooks(filters, signal),
    enabled,
  })
}

export function useNotebookCache() {
  const client = useQueryClient()
  return {
    async save(notebook: Notebook) {
      const queryKey = notebookKey(notebook.id)
      await client.cancelQueries({ queryKey })
      client.setQueryData(queryKey, notebook)
      void client.invalidateQueries({ queryKey: notebookListsKey })
    },
    async remove(id: string) {
      await client.invalidateQueries({ queryKey: notebookKey(id), refetchType: 'none' })
      void client.invalidateQueries({ queryKey: notebookListsKey })
    },
  }
}
