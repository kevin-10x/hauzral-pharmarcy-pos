export function adapter(sqlite){
  return {
    prepare(sql){
      const make=(args=[])=>({
        first:async()=>sqlite.prepare(sql).get(...args),
        all:async()=>({results:sqlite.prepare(sql).all(...args)}),
        run:async()=>{const r=sqlite.prepare(sql).run(...args);return{meta:{changes:Number(r.changes),last_row_id:Number(r.lastInsertRowid)}};}
      });
      return {...make(),bind:(...args)=>make(args)};
    },
    async batch(stmts){
      sqlite.exec('BEGIN IMMEDIATE');try{const out=[];for(const s of stmts)out.push(await s.run());sqlite.exec('COMMIT');return out;}catch(e){sqlite.exec('ROLLBACK');throw e;}
    },
    async exec(sql){sqlite.exec(sql);}
  };
}
