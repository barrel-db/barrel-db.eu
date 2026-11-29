// translation_of: src/data/components/design.ts source_hash: 3794c15139c9525c
// French text for the barrel_design library page. Code, calls and outputs come from the English file.
import { overlay } from '../../overlay';
import { design as en } from '../../components/design';

export const design = overlay(en, {
  lead: 'Des vues tenues à jour à chaque écriture : des listes et des totaux par catégorie, actualisés quand les documents changent, pour qu’une lecture vienne d’un index et non d’un parcours complet.',
  problem: 'Une application demande sans cesse les mêmes listes et les mêmes totaux : quelles factures sont ouvertes, ce que doit chaque client. barrel_design les garde comme des vues d’une base barrel_docdb, mises à jour à chaque écriture, et les lit par clé, par plage ou par catégorie, totalisées avec `_sum`, `_count` ou un reducer Wasm. Une lecture peut d’abord attendre une écriture donnée.',
  useWhen: [
    'Vous lisez la même liste par catégorie ou le même total à chaque chargement de page.',
    'Une lecture doit inclure une écriture donnée, comme un paiement avant l’émission d’un relevé.',
    'La logique de votre map va au-delà d’un chemin dans le document : écrivez-la en WAT, Zig ou Rust comme map Wasm.',
  ],
  notWhen: [
    'Une requête ponctuelle : lancez directement du [BQL](/docs/guides/query-bql).',
    'Vous utilisez l’image Docker officielle ou les archives tar : elles sont construites sur OTP 28, sans barrel_design.',
    'Les lecteurs ne doivent voir que certains documents : une vue expose les données de chaque document qu’elle indexe.',
  ],
  external: 'erlang_wasm 0.14.0, qui demande Erlang/OTP 29',
  standalone: { short: 'Oui, avec docdb', text: 'Oui, à côté de barrel_docdb dans votre release. Les vues sont aussi une source BQL pour `barrel:query`, et barrel_server les sert sur HTTP dans une compilation `design_server`.' },
  install: { label: 'dépendances rebar.config', note: 'Demande OTP 29. Dans l’umbrella : `rebar3 as design compile`, et avec le serveur, `rebar3 as design_server release -n barrel_server`.' },
  reachedThrough: ['API Erlang (`barrel_design`)', 'BQL, comme source `view`', 'REST sous `/db/:db/_design` (compilation design_server)'],
  config: [
    { title: 'Environnement de l’application (barrel_design)', rows: [
      { meaning: 'Magasins des vues, un répertoire par base ; pas dans le `data_dir` de barrel_docdb' },
      { def: 'la moitié des schedulers', meaning: 'Tâches d’invité qui tournent en même temps sur le nœud' },
      { meaning: 'Tâches d’invité qui tournent en même temps pour une base' },
      { meaning: 'Durée pendant laquelle une lecture paginée inutilisée garde son snapshot' },
      { meaning: 'Fréquence à laquelle les bases ouvertes sont examinées pour y trouver des designs' },
      { def: 'aucun', meaning: 'Clé de signature et liste de confiance pour la publication vers d’autres nœuds' },
    ] },
  ],
  api: [
    { title: 'Designs', rows: [
      { task: 'Installer ou mettre à niveau', returns: '`{ok, #{outcome := installed}}`, `unchanged` pour la même version' },
      { task: 'Supprimer', returns: '`ok` ; `withdraw => true` signe un retrait' },
      { task: 'Essayer sur des documents d’exemple', returns: 'les lignes par document, sans installer' },
    ] },
    { title: 'Vues', rows: [
      { task: 'Lire des lignes ou des totaux', returns: '`{ok, Rows, Meta}`, une `continuation` quand d’autres lignes suivent' },
      { task: 'Rattraper' },
      { task: 'Vérifier', returns: '`dormant`, `building` ou `complete`, erreurs, blocages' },
    ] },
  ],
  examples: [
    { title: 'Factures ouvertes et total d’un client', intro: 'Le démarrage rapide du guide [Vues maintenues](/docs/guides/design-views), réduit à sa dernière lecture. La vue lit des chemins du document : elle n’a donc besoin d’aucune chaîne d’outils Wasm.', label: 'Shell Erlang', outputLabel: 'Sortie d’une exécution de ce code (checkpoint omis)' },
  ],
  limits: [
    'Demande Erlang/OTP 29. L’image officielle et les archives tar sont construites sans barrel_design, et leurs routes de design répondent 501.',
    'Un design reste sur le nœud où il a été installé ; publiez-le pour le partager avec d’autres nœuds.',
    'Une continuation ne fonctionne que sur le nœud qui l’a émise, et expire après 30 secondes sans utilisation.',
    'Les invités Wasm tournent dans un interpréteur, sous un budget de fuel, jamais comme du code compilé.',
  ],
  guides: [
    { label: 'Vues maintenues' },
    { label: 'Interroger avec BQL' },
    { label: 'Lancer le serveur' },
  ],
});
