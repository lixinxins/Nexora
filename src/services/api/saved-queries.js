import { request } from './client.js'

// list、remove 返回查询列表。save 返回 { saved, items }，重命名时省略 sql。
export const savedQueries = {
  list: () => request('saved_queries_list'),
  save: ({ id, scope, name, sql }) => request('saved_queries_save', { id, scope, name: name.trim(), sql }),
  remove: ({ id, scope }) => request('saved_queries_remove', { id, scope })
}
