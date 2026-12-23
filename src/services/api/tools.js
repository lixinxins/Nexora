import { request, invalidateData } from './client.js'

export const tools = {
  async run(input, progress) {
    try {
      return await request('tools_job', input, progress)
    } finally {
      if (['transfer', 'dataSync', 'schemaSync', 'restore', 'import', 'script'].includes(input.mode))
        invalidateData()
    }
  },
  results: (input, progress = () => {}) => request('tools_results', input, progress),
  preview: (input, progress = () => {}) => request('tools_transfer_plan', input, progress),
  routine: (input) => request('tools_routine', input),
  saveImage: (name, content) => request('tools_save_image', { name, content }),
  logs: (key, offset = 0) => request('tools_store', { op: 'logs', kind: 'job', key, offset }),
  list: async (kind, scope, offset, limit) =>
    (await request('tools_store', { op: 'list', kind, scope, offset, limit })).items,
  store: (kind, item) => request('tools_store', { op: 'save', kind, item }),
  remove: (kind, key) => request('tools_store', { op: 'delete', kind, key })
}
