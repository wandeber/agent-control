import { taskList } from "./harness-tasks.js";
import { isPublic, jsonRecord, record } from "./local.js";
export function openCodeTaskReader(db, v2) {
    try {
        if (!v2) {
            // v1 replaces the persisted list as a transaction, including clears.
            const current = db.prepare("select content, status from todo where session_id=? order by position limit 100");
            return id => {
                try {
                    return taskList(current.all(id), "content");
                }
                catch {
                    return undefined;
                }
            };
        }
        const hasRevert = db.prepare("select 1 from pragma_table_info('session_v2') where name='revert'").get();
        const hasParts = db.prepare("select 1 from sqlite_master where type='table' and name='session_part'").get();
        // v2 uses the latest completed native todowrite, which stores the full
        // list in its input. Older messages can store the same tool part inline.
        const current = db.prepare(`with visible as (
        select m.id, m.seq, m.data from session_message m
        where m.session_id=@id and m.type='assistant'
        ${hasRevert ? `and m.seq < coalesce((select boundary.seq from session_v2 s
          join session_message boundary on boundary.session_id=s.id and boundary.id=
            case when json_valid(s.revert) then json_extract(s.revert,'$.messageID') end
          where s.id=@id), 9223372036854775807)` : ""}
        order by m.seq desc limit 200
      ), tools as (
        ${hasParts ? `select p.data, m.seq, p.ordinal from visible m join session_part p on p.message_id=m.id
          where p.session_id=@id and p.type='tool'
          union all` : ""}
        select part.value as data, m.seq, part.key as ordinal from visible m
          join json_each(case when json_valid(m.data) then json_extract(m.data,'$.content') end) part
          where part.type='object' and json_extract(part.value,'$.type')='tool'
          ${hasParts ? "and not exists (select 1 from session_part p where p.message_id=m.id)" : ""}
      )
      select data from tools where json_valid(data) and json_extract(data,'$.name')='todowrite'
        and json_extract(data,'$.state.status')='completed' order by seq desc, ordinal desc limit 1`);
        return id => {
            try {
                const part = current.get({ id });
                const tool = part && jsonRecord(part.data);
                const state = record(tool?.state);
                const input = record(state?.input);
                if (tool && state && input && isPublic(tool) && isPublic(state) && isPublic(input))
                    return taskList(input.todos, "content");
            }
            catch { /* Missing or changing local metadata. */ }
        };
    }
    catch { /* Old or partial installations may lack task metadata. */ }
}
