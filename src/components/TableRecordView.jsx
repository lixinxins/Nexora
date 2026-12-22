export default function TableRecordView({ columns, row, displayValue }) {
  return (
    <div className="table-record-view">
      {row ? (
        columns.map((column) => (
          <dl key={column}>
            <dt>{column}</dt>
            <dd>{displayValue(row[column], column)}</dd>
          </dl>
        ))
      ) : (
        <div className="table-data-empty">请先在表格视图中选择一条记录</div>
      )}
    </div>
  )
}
