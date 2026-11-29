import type { ComponentContent } from './types';

const code = `{ok, _} = application:ensure_all_started(barrel_design).
Db = <<"billing">>.
{ok, _} = barrel_docdb:create_db(Db).
Invoice = fun(Id, Due, Lines) ->
    #{<<"id">> => Id, <<"type">> => <<"invoice">>,
      <<"customer">> => <<"Ada">>, <<"status">> => <<"open">>,
      <<"due_on">> => Due, <<"line_cents">> => Lines}
end.
{ok, _} = barrel_docdb:put_doc(Db,
    Invoice(<<"inv-102">>, <<"2026-12-01">>, [1250, 750, -200])).
{ok, _} = barrel_docdb:put_doc(Db,
    Invoice(<<"inv-101">>, <<"2026-12-15">>, [1000, -250])).
Design = #{name => <<"receivables">>, version => 1,
  views => #{<<"open_by_customer">> => #{
    select => <<"SELECT * FROM db WHERE type = 'invoice'"
                " AND status = 'open'">>,
    key => [#{path => [<<"customer">>], type => text, category => true},
            #{path => [<<"due_on">>], type => text}],
    value => #{sum => [<<"line_cents">>]},
    reduce => '_sum'}}}.
{ok, #{outcome := installed}} = barrel_design:install(Db, Design, #{}).
View = {<<"receivables">>, <<"open_by_customer">>}.
{ok, Seen} = barrel_docdb:db_observed_version(Db).
barrel_design:query(Db, View, #{key_prefix => [<<"Ada">>],
    group_level => 1, freshness => {wait_for, Seen}, timeout_ms => 5000}).`;

const output = `{ok,[#{value => 2550,key => [<<"Ada">>]}],
    #{status => complete, checkpoint => #{...}, generation => 1}}`;

export const design: ComponentContent = {
  slug: 'design',
  lead: 'Views that follow every write: lists and totals by category, kept current as documents change, so a read comes from an index instead of a scan.',
  problem: 'An application asks for the same lists and totals over and over: which invoices are open, what each customer owes. barrel_design keeps them as views of a barrel_docdb database, updated on every write, and reads them by key, range or category, totalled with `_sum`, `_count` or a Wasm reducer. A read can wait for a given write first.',
  useWhen: [
    'You read the same categorized list or total on every page load.',
    'A read must include a given write, such as a payment before a statement is issued.',
    'Your map logic is more than a document path: write it in WAT, Zig or Rust as a Wasm map.',
  ],
  notWhen: [
    'A one-off query: run [BQL](/docs/guides/query-bql) directly.',
    'You run the official Docker image or tarballs: they are built on OTP 28 without barrel_design.',
    'Readers may only see some documents: a view exposes data from every document it indexes.',
  ],
  dependsOn: ['docdb'],
  external: 'erlang_wasm 0.14.0, which needs Erlang/OTP 29',
  standalone: { short: 'Yes, with docdb', text: 'Yes, next to barrel_docdb in your release. Views are also a BQL source for `barrel:query`, and barrel_server serves them over HTTP in a `design_server` build.' },
  install: { code: '{barrel_design, "~> 0.1"}', lang: 'erlang', label: 'rebar.config deps', note: 'Needs OTP 29. In the umbrella: `rebar3 as design compile`; with the server, `rebar3 as design_server release -n barrel_server`.' },
  reachedThrough: ['Erlang API (`barrel_design`)', 'BQL, as the `view` source', 'REST under `/db/:db/_design` (design_server build)'],
  config: [
    { title: 'App env (barrel_design)', rows: [
      { key: 'data_dir', def: '"data/barrel_design"', meaning: 'View stores, one directory per database; not inside barrel_docdb `data_dir`' },
      { key: 'node_jobs', def: 'half the schedulers', meaning: 'Guest jobs running at once on the node' },
      { key: 'db_jobs', def: '2', meaning: 'Guest jobs running at once for one database' },
      { key: 'cursor_ttl_ms', def: '30000', meaning: 'How long an unused paged read keeps its snapshot' },
      { key: 'discover_ms', def: '1000', meaning: 'How often open databases are checked for designs' },
      { key: 'publisher, published', def: 'none', meaning: 'Signing key and trust list for publication to other nodes' },
    ] },
  ],
  api: [
    { title: 'Designs', rows: [
      { task: 'Install or upgrade', call: 'barrel_design:install/3,4', returns: '`{ok, #{outcome := installed}}`, `unchanged` for the same version' },
      { task: 'Remove', call: 'barrel_design:uninstall/2,3', returns: '`ok`; `withdraw => true` signs a withdrawal' },
      { task: 'Try on sample documents', call: 'barrel_design:preview/3,4', returns: 'per-document rows, without installing' },
    ] },
    { title: 'Views', rows: [
      { task: 'Read rows or totals', call: 'barrel_design:query/3', returns: '`{ok, Rows, Meta}`, a `continuation` when more rows follow' },
      { task: 'Catch up', call: 'barrel_design:refresh/2,3', returns: '`{ok, #{instance_id, last_seq}}`' },
      { task: 'Check', call: 'barrel_design:status/2', returns: '`dormant`, `building` or `complete`, errors, stalls' },
    ] },
  ],
  examples: [
    { title: 'Open invoices and a customer total', intro: 'The quickstart of the [Maintained views](/docs/guides/design-views) guide, shortened to its last read. The view reads document paths, so it needs no Wasm toolchain.', label: 'Erlang shell', code, output, outputLabel: 'Output, from a run of this code (checkpoint elided)' },
  ],
  limits: [
    'Needs Erlang/OTP 29. The official image and tarballs are built without barrel_design, and their design routes answer 501.',
    'A design stays on the node it was installed on; publish it to share it with other nodes.',
    'A continuation works only on the node that issued it, and expires after 30 seconds unused.',
    'Wasm guests run in an interpreter under fuel, never as compiled code.',
  ],
  guides: [
    { label: 'Maintained views', href: '/docs/guides/design-views' },
    { label: 'Query with BQL', href: '/docs/guides/query-bql' },
    { label: 'Run the server', href: '/docs/guides/rest-server' },
  ],
};
