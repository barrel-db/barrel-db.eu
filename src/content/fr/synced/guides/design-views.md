---
translation_of: src/content/synced/guides/design-views.md
source_hash: "bf508584e5f06674"
title: "Vues maintenues avec barrel_design"
description: "Une équipe de facturation peut se servir des vues Barrel pour voir quelles factures sont ouvertes et combien chaque client doit. Barrel met la liste à jour en arrière-plan à mesure que les factures et les paiements changent. L’application peut réutiliser la liste chaque fois que quelqu’un ouvre un tableau de bord."
source: "docs/guides/design-views.md"
---

Une équipe de facturation peut se servir des vues Barrel pour voir quelles factures sont ouvertes et combien chaque client doit. Barrel met la liste à jour en arrière-plan à mesure que les factures et les paiements changent. L’application peut réutiliser la liste chaque fois que quelqu’un ouvre un tableau de bord.

Chaque liste occupe du stockage et demande du temps de traitement pour rester à jour. Un tableau de bord peut afficher tout de suite le dernier solde disponible, même si un paiement récent est encore en cours de traitement. Avant d’émettre un relevé, l’application peut attendre que le solde inclue ce paiement. Les vues conviennent quand des personnes posent sans cesse la même question et ont besoin de maîtriser à quel point la réponse est à jour.

Pour les développeurs, `barrel_design` tient à jour des listes et des totaux sur une base de données Barrel à mesure que les documents changent. Vous enregistrez une vue une seule fois, en installant un design qui la contient, et à partir de là ses lignes suivent chaque écriture : factures ouvertes par client avec un solde par client, ventes par mois, tâches par personne assignée. Un worker en arrière-plan transforme chaque document correspondant en lignes enregistrées. Lire ces lignes ne relance pas le map (la règle qui produit les lignes). Si une requête demande un total, Barrel combine leurs valeurs au moment de la lecture. Un reducer WebAssembly personnalisé s’exécute pendant cette requête et occupe un emplacement d’invité (guest).

## Votre première vue

Ce parcours exécute une vraie fonction WebAssembly sur les factures d’Ada : un map de facturation écrit en Rust, compilé et inclus dans le dépôt Barrel. Il vous faut Erlang/OTP 29 et le dépôt. Rebar récupère erlang_wasm, le runtime Wasm, quand il compile barrel_design : vous n’avez donc besoin ni de chaîne d’outils Rust ou Zig, ni de clé de signature, ni de serveur HTTP.

### Démarrer Barrel avec la prise en charge de Wasm

Compilez une fois depuis la racine du dépôt, puis lancez un shell dans un répertoire vide. Les bases de données et le magasin des vues sont écrits sous `data/` dans ce répertoire :

```sh
# depuis la racine du dépôt
rebar3 as design compile
export BARREL=$PWD
cd "$(mktemp -d)"
ERL_LIBS=$BARREL/_build/design/lib erl
```

```erlang
{ok, _} = application:ensure_all_started(barrel_design).
```

Démarrer barrel_design démarre aussi barrel_docdb et le runtime Wasm. Pour ajouter plutôt barrel_design à votre propre application, voir [L’ajouter à votre application](#lajouter-à-votre-application).

### Exécuter la fonction de facturation sur une facture

Le map de facturation lit trois champs d’une facture : le client, la date d’échéance et les montants des lignes de facture. Il émet une ligne, avec pour clé le client et la date d’échéance, et pour valeur la somme des lignes de facture. Chargez le module compilé, décrivez la vue qu’il sert, et prévisualisez-la sur la première facture d’Ada, dont les lignes de facture font 1 250, 750 et -200 centimes :

```erlang
{ok, Wasm} = file:read_file(os:getenv("BARREL") ++
    "/apps/barrel_design/test/guests/rust_open_by_customer.wasm").
Fields = [{[<<"customer">>], text}, {[<<"due_on">>], text},
          {[<<"line_cents">>], {array, i64}}].
Open = #{select => <<"SELECT * FROM db WHERE type = 'invoice' AND status = 'open'">>,
         map => #{fields => Fields},
         key => [#{type => text, category => true}, #{type => text}],
         value => #{type => i64}, reduce => '_sum'}.
Invoice = fun(Id, Due, Lines) ->
    #{<<"id">> => Id, <<"type">> => <<"invoice">>, <<"customer">> => <<"Ada">>,
      <<"status">> => <<"open">>, <<"due_on">> => Due, <<"line_cents">> => Lines}
end.
barrel_design:preview({wasm, Wasm}, Open,
    [Invoice(<<"inv-102">>, <<"2026-12-01">>, [1250, 750, -200])]).
```

```
{ok,[#{id => <<"inv-102">>,selected => true,
       rows => [#{value => 1800,key => [<<"Ada">>,<<"2026-12-01">>]}]}]}
```

`preview` exécute la vue sans rien installer. La facture donne une ligne : la clé `["Ada", "2026-12-01"]` et la valeur 1 800, son solde. Le map lit les champs par position, dans l’ordre où `Fields` les liste. Pour changer ce qu’il fait, suivez [Écrire votre premier map Wasm en Rust](/fr/docs/guides/wasm-map-rust).

### L’installer et lire la vue

Créez la base, écrivez les deux factures d’Ada et installez la même fonction comme vue. Le design nomme le module par son digest, le SHA-256 de ses octets, et `install/3` reçoit les octets une seule fois :

```erlang
Db = <<"billing">>.
{ok, _} = barrel_docdb:create_db(Db).
{ok, _} = barrel_docdb:put_doc(Db, Invoice(<<"inv-102">>, <<"2026-12-01">>, [1250, 750, -200])).
{ok, _} = barrel_docdb:put_doc(Db, Invoice(<<"inv-101">>, <<"2026-12-15">>, [1000, -250])).
Digest = crypto:hash(sha256, Wasm).
Design = #{name => <<"receivables">>, version => 1,
           views => #{<<"open_by_customer">> =>
                          Open#{map => #{module => Digest, fields => Fields}}}}.
{ok, #{outcome := installed}} = barrel_design:install(Db, Design, #{Digest => Wasm}).
View = {<<"receivables">>, <<"open_by_customer">>}.
```

`select` ne garde que les factures ouvertes. La première partie de `key` les regroupe par client, et la seconde range les factures de chaque client dans l’ordre des dates d’échéance. La valeur du map additionne les lignes d’une facture. `_sum` additionne ces montants de facture quand vous demandez le solde du client.

La vue se construit en arrière-plan. Prenez la dernière écriture de la base et laissez la lecture attendre que la vue l’inclue. Vous obtenez les factures d’Ada dans l’ordre des dates d’échéance :

```erlang
{ok, BothWritten} = barrel_docdb:db_observed_version(Db).
barrel_design:query(Db, View, #{key_prefix => [<<"Ada">>], reduce => false,
                                freshness => {wait_for, BothWritten}, timeout_ms => 5000}).
```

```
{ok,[#{id => <<"inv-102">>,value => 1800,key => [<<"Ada">>,<<"2026-12-01">>]},
     #{id => <<"inv-101">>,value => 750,key => [<<"Ada">>,<<"2026-12-15">>]}],
    #{status => complete, checkpoint => #{...}, generation => 1}}
```

Et son solde :

```erlang
barrel_design:query(Db, View, #{key_prefix => [<<"Ada">>], group_level => 1}).
```

```
{ok,[#{value => 2550,key => [<<"Ada">>]}],
    #{status => complete, checkpoint => #{...}, generation => 1}}
```

Marquez comme payée la facture de 1 800 centimes, prenez la nouvelle dernière écriture, et relisez le solde en attendant cette écriture :

```erlang
{ok, Inv102} = barrel_docdb:get_doc(Db, <<"inv-102">>).
{ok, _} = barrel_docdb:put_doc(Db, Inv102#{<<"status">> => <<"paid">>}).
{ok, Paid} = barrel_docdb:db_observed_version(Db).
barrel_design:query(Db, View, #{key_prefix => [<<"Ada">>], group_level => 1,
                                freshness => {wait_for, Paid}, timeout_ms => 5000}).
```

```
{ok,[#{value => 750,key => [<<"Ada">>]}],
    #{status => complete, checkpoint => #{...}, generation => 1}}
```

Ada doit maintenant 750 centimes. Pour un tableau de bord, vous pouvez afficher le dernier solde dont Barrel dispose : sans `freshness`, une lecture répond tout de suite à partir des lignes enregistrées jusque-là, et juste après le paiement elle peut donc encore afficher 2 550. Pour un relevé qui doit inclure ce paiement, utilisez `freshness => {wait_for, Paid}`. (Les sorties ci-dessus viennent d’une exécution de ces lignes de code ; les checkpoints sont élidés.)

### Utiliser les champs et les sommes intégrés

Les mêmes lignes n’ont besoin d’aucun module. Une vue peut prendre sa clé dans des chemins du document et additionner une liste pour sa valeur, et Barrel calcule lui-même les lignes :

```erlang
PathsView = #{select => <<"SELECT * FROM db WHERE type = 'invoice' AND status = 'open'">>,
              key => [#{path => [<<"customer">>], type => text, category => true},
                      #{path => [<<"due_on">>], type => text}],
              value => #{sum => [<<"line_cents">>]},
              reduce => '_sum'}.
{ok, #{outcome := installed}} = barrel_design:install(Db,
    #{name => <<"receivables_paths">>, version => 1,
      views => #{<<"open_by_customer">> => PathsView}}, #{}).
```

Lue avec les mêmes options, elle donne les mêmes lignes et les mêmes soldes que la fonction de facturation. Utilisez des chemins quand ils suffisent à décrire les lignes ; écrivez un map quand une ligne demande une logique qu’ils ne peuvent pas exprimer, comme un montant calculé à partir de plusieurs champs.

## Fonctionnement

**Les éléments.** Un design est un paquet nommé et versionné que vous installez dans une base de données, et il contient des vues. Une vue dit quels documents elle veut (une condition BQL) et comment transformer chacun d’eux en lignes : une clé qui les ordonne et les regroupe, et une valeur. La règle qui produit les lignes est le map : soit des chemins dans le document, sans code, soit un petit programme WebAssembly pour une logique que les chemins ne peuvent pas exprimer. Un reducer totalise les valeurs d’un groupe : `_sum`, `_count`, ou un reducer que vous écrivez en Wasm.

**Garder une vue à jour.** Chaque vue a un worker. Il construit d’abord les lignes des documents déjà présents, puis suit le flux de changements de la base : chaque écriture, suppression, chargement en masse et changement répliqué, que quelqu’un lise la vue ou non. Il enregistre un lot de lignes et son checkpoint, la dernière écriture incluse dans les lignes enregistrées, en une seule écriture, dans un magasin à côté de la base (chiffré avec la clé de la base quand la base est chiffrée) : après un crash ou un redémarrage, il reprend donc là où il s’était arrêté. Quand une nouvelle version change la façon dont une vue calcule ses lignes, les nouvelles lignes sont construites comme une nouvelle génération, une version construite des lignes, à côté de l’ancienne, qui continue de répondre jusqu’à ce que la nouvelle l’ait rattrapée. Une vue avec `build => on_first_read` n’indexe rien avant sa première lecture.

**Lire.** Vous choisissez les lignes par clé, par plage de clés ou par les premières parties de la clé, et vous les totalisez par catégorie. Lire ces lignes ne relance pas le map ; un total est combiné au moment de la lecture, et un reducer Wasm s’exécute pendant cette lecture. Toutes les pages d’une même lecture voient le même instant : les sous-totaux concordent donc même pendant que des documents changent. Une lecture donne le dernier état enregistré ; pour voir une écriture que vous venez de faire, demandez-lui d’attendre cette écriture, ou rafraîchissez la vue. Chaque requête a une seule limite de temps pour tout ce qu’elle fait, et quand elle est écoulée vous obtenez ce qui a été terminé et, si elle a progressé, un jeton pour continuer. Les mêmes vues sont une source BQL : les routes de requête HTTP et MCP les atteignent donc aussi.

**Exécuter votre code en sécurité.** Un invité (guest) est le programme WebAssembly que votre application fournit pour une vue. Un map Wasm s’exécute une fois par document modifié, dans une instance neuve, avec un budget de fuel qui plafonne son travail, une limite de temps, une petite mémoire fixe et deux fonctions Barrel : lire un champ et émettre une ligne. Le nœud plafonne le nombre de tâches d’invité qui tournent en même temps sur toutes ses bases. Quand un map échoue sur un document (un trap, son fuel épuisé, une limite), les lignes de ce document disparaissent et l’erreur est comptée jusqu’à ce que le document ou le design change. Quand un appel manque seulement de temps, c’est le nœud qui était lent, pas le document qui était fautif : la vue garde ce lot, le réessaie et se déclare `stalled` en attendant. Une version corrigée installée entre-temps se construit à côté de la génération bloquée et prend le relais une fois qu’elle l’a rattrapée. Quand un design est désinstallé ou retiré, son code invité s’arrête : l’appel revient une fois qu’aucune tâche du design ne tourne, et aucune ne démarre ensuite.

**Partager un design.** Un design que vous installez reste sur ce nœud. Pour le proposer à d’autres nœuds, publiez-le : votre nœud le signe et enregistre la copie signée comme un document qui se réplique avec la base. Un nœud qui la reçoit ne l’installe que si sa propre liste de confiance accepte cette clé pour ce nom et cette base source.

La [note d’architecture](https://github.com/barrel-db/barrel/blob/main/docs/architecture/wasm-views.md) explique chaque partie en détail.

## L’ajouter à votre application

barrel_design s’exécute dans votre release Erlang à côté de barrel_docdb et nécessite Erlang/OTP 29 (son runtime Wasm l’exige).

```erlang
%% rebar.config
{deps, [
    {barrel_docdb, "~> 3.4"},
    {barrel_design, "~> 0.1"}
]}.
```

Démarrez-le avec votre application, et donnez-lui son propre répertoire :

```erlang
%% src/my_app.app.src
{applications, [kernel, stdlib, barrel_docdb, barrel_design]},

%% config/sys.config
[{barrel_docdb, [{data_dir, "data/docdb"},
                 {reserved_paths, ["data/design"]}]},
 {barrel_design, [{data_dir, "data/design"}]}].
```

Le répertoire de barrel_design ne doit pas se trouver dans celui de barrel_docdb. barrel_design réserve ce répertoire au démarrage, pour qu’aucune base, restauration ou branche ne puisse l’utiliser, et refuse de démarrer, sans rien supprimer, si une base l’utilise déjà. Le lister dans `reserved_paths` tient aussi les bases hors de ce répertoire avant que barrel_design démarre. Dans le dépôt Barrel, compilez-le avec `rebar3 as design compile`.

## Enregistrer une vue

Vous enregistrez des vues en installant le design qui les contient. Un design est fait de simples données :

```erlang
Db = <<"invoices">>,
Design = #{name => <<"receivables">>, version => 1,
           views => #{<<"open_by_customer">> => #{
               select => <<"SELECT * FROM db WHERE type = 'invoice' AND status = 'open'">>,
               key => [#{path => [<<"customer">>], type => text, category => true},
                       #{path => [<<"due_on">>], type => text}],
               value => #{sum => [<<"line_cents">>]},
               reduce => '_sum'}}},
{ok, #{outcome := installed}} = barrel_design:install(Db, Design, #{}).
```

Le troisième argument contient les modules Wasm. Cette vue prend tout dans des chemins du document, elle n’en a donc besoin d’aucun : passez `#{}`. [Ajouter une logique sur mesure avec Wasm](#ajouter-une-logique-sur-mesure-avec-wasm) explique les modules.

| Champ du design | Sens |
|---|---|
| `name` | Lettres minuscules, chiffres et `_`, en commençant par une lettre. |
| `version` | Un entier positif. Un design ne change qu’avec une version plus élevée. |
| `views` | Nom de vue vers vue. |
| `title` | Légende facultative. |

| Champ de la vue | Sens |
|---|---|
| `select` | Quels documents : `SELECT * FROM db WHERE ...`, une condition sur un seul document, sans `ORDER BY`, `LIMIT` ni projection. |
| `key` | Une partie de clé ou une liste de parties, chacune `#{path, type}` avec le type `text`, `i64`, `bool` ou `any`. `category => true` sur les premières parties en fait des groupes qu’une lecture peut totaliser. |
| `value` | `#{path, type}`, `#{sum => Path}` (la somme d’un tableau d’entiers), ou absent. |
| `reduce` | `'_sum'`, `'_count'`, un [reducer Wasm](#totaliser-avec-un-reducer-wasm), ou absent. |
| `map` | Absent pour des chemins, ou un [map Wasm](#ajouter-une-logique-sur-mesure-avec-wasm). |
| `limits` | [Limites](#limites) de l’invité et de la lecture. |
| `build` | `eager` (par défaut) ou `on_first_read`. |
| `title` | Légende facultative. |

`install/3` vérifie tout avant de stocker quoi que ce soit, puis répond :

- `{ok, #{outcome := installed}}` la première fois, et pour une version plus élevée ;
- `{ok, #{outcome := unchanged}}` pour la même version avec le même contenu : rien n’est stocké de nouveau et aucune vue n’est reconstruite ;
- `{error, {version_conflict, Name, Version}}` pour la même version avec un contenu différent ;
- `{error, {stale_version, Name, Installed}}` pour une version plus basse ;
- une erreur qui nomme le champ quand le manifeste est incorrect.

La réponse liste aussi la génération et le statut de chaque vue, et `barrel_design:list(Db)` renvoie les designs installés. La vue se construit sur les documents déjà présents, puis suit chaque écriture, y compris les écritures en masse et répliquées, les résolutions de conflits et les suppressions, sans que personne ne la lise. Elle reprend depuis son checkpoint après un redémarrage.

## Livrer les designs avec votre application

Installez vos designs au démarrage de votre application, une fois sa base ouverte. L’installation est idempotente : le même appel convient donc au premier démarrage, à chaque redémarrage et sur chaque nœud :

```erlang
%% par exemple dans le init/1 de votre superviseur principal, après l'ouverture de la base
ensure_designs(Db) ->
    Wasm = read_priv("open_by_customer.wasm"),
    Digest = crypto:hash(sha256, Wasm),
    case barrel_design:install(Db, receivables(Digest), #{Digest => Wasm}) of
        {ok, #{outcome := _}} -> ok;                %% installé ou inchangé
        {error, {stale_version, _, _}} -> ok;       %% une release plus récente est passée avant
        {error, _} = Error -> Error
    end.

read_priv(File) ->
    {ok, Bin} = file:read_file(filename:join(code:priv_dir(my_app), File)),
    Bin.
```

Gardez le manifeste du design dans votre code (ici `receivables/1`) et ses modules dans `priv/`. `install/3` revient une fois le design stocké ; les vues se construisent en arrière-plan. Chaque nœud qui sert les vues fait le même appel, ou bien vous installez sur un nœud et vous [publiez](#publier-un-design-pour-les-autres-nœuds) vers les autres.

## Lire une catégorie et son total

```erlang
View = {<<"receivables">>, <<"open_by_customer">>},
{ok, Rows, _} = barrel_design:query(Db, View,
    #{key_prefix => [<<"Ada">>], reduce => false, limit => 20}),
%% [#{id := <<"inv-102">>, key := [<<"Ada">>, <<"2026-12-01">>], value := 1800}, ...]
{ok, [#{key := [<<"Ada">>], value := 2550}], _} =
    barrel_design:query(Db, View, #{key_prefix => [<<"Ada">>], group_level => 1}).
```

- `key`, `key_prefix` (des premières parties entières) et `start_key`/`end_key` avec `inclusive_end` sélectionnent les lignes ; `limit` (100 par défaut) et la `continuation` renvoyée les parcourent page par page.
- `reduce` totalise les lignes sélectionnées, par groupe des `group_level` premières parties (`0` pour un seul total, `exact` pour des clés entières). Il est actif par défaut quand la vue a un reducer.
- Chaque réponse nomme la génération et le checkpoint de la base qu’elle couvre. Avant la fin de la première construction, une lecture répond `{error, {building, Checkpoint}}`.

Les pages d’une même lecture viennent du même instant. La première page qui a une suite épingle un snapshot, et chaque `continuation` le lit : les sous-totaux concordent donc même pendant que des documents passent d’une catégorie à une autre. Passez une continuation avec les mêmes options que celles qui ont choisi les lignes (`key`, plages, `key_prefix`, `reduce`, `group_level`) ; `limit` et `timeout_ms` peuvent changer. Une continuation ne fonctionne que sur le nœud qui l’a émise ; après 30 secondes sans usage (`cursor_ttl_ms`) ou au-delà de 256 par base (`max_cursors`), elle répond `{error, stale_cursor}`. `pin => true` garde le snapshot même pour une seule page et renvoie `page_start`, un jeton qui rejoue la page ; `release_cursor/2` en libère un plus tôt.

Chaque appel a une seule échéance pour tout ce qu’il fait : `timeout_ms`, ou le `read_timeout_ms` de la vue (5 secondes). Un appel se termine de l’une de ces façons :

| Réponse | Sens | Que faire |
|---|---|---|
| `{ok, Rows, #{continuation := Next}}` | Une page, avec une suite. | Gardez `Rows`, puis rappelez avec `continuation => Next`. |
| `{ok, Rows, Meta}` sans `continuation` | La dernière page. | Terminé. |
| `{error, {timeout, #{rows := Rows, continuation := Next}}}` | L’échéance a coupé l’appel après qu’il a progressé. | Gardez `Rows` une seule fois, puis rappelez avec `continuation => Next` ; le nouvel appel a sa propre échéance. |
| `{error, {timeout, #{rows := [], reached := Checkpoint}}}` sans `continuation` | L’échéance est arrivée avant que l’appel progresse. | Relancez la même entrée (un premier appel, ou le même jeton), un nombre limité de fois. |
| `{error, {timeout, #{reached := Reached}}}` | Une attente de fraîcheur a expiré avant qu’aucune ligne ne soit lue. `Reached` est le checkpoint atteint par la vue, `building` avant la fin de sa première construction, ou absent (`#{}`) quand son worker n’a pas répondu à temps. | Relancez avec un `timeout_ms` plus grand, ou lisez sans l’attente. |

Cette boucle lit une plage entière, ne garde jamais une ligne deux fois et ne réessaie jamais indéfiniment :

```erlang
read_all(Db, View, Opts) ->
    read_all(Db, View, Opts, Opts, [], 3).

read_all(Db, View, Opts, Input, Acc, Tries) ->
    case barrel_design:query(Db, View, Input) of
        {ok, Rows, #{continuation := Next}} ->
            read_all(Db, View, Opts, Opts#{continuation => Next}, Acc ++ Rows, 3);
        {ok, Rows, _} ->
            {ok, Acc ++ Rows};
        {error, {timeout, #{rows := Rows, continuation := Next}}} ->
            %% a progressé : garder ces lignes, repartir du nouveau jeton
            read_all(Db, View, Opts, Opts#{continuation => Next}, Acc ++ Rows, 3);
        {error, {timeout, _}} when Tries > 1 ->
            %% pas de progrès ni de nouveau jeton : la même entrée à nouveau
            read_all(Db, View, Opts, Input, Acc, Tries - 1);
        {error, _} = Error ->
            Error
    end.
```

Une continuation n’est renvoyée que si l’appel a progressé : les suivre ne boucle donc jamais.

## Attendre une écriture, ou rafraîchir

Une lecture répond tout de suite à partir des lignes enregistrées. Pour lire votre propre écriture, attendez-la :

```erlang
{ok, _} = barrel_docdb:put_doc(Db, Invoice#{<<"status">> => <<"paid">>}),
{ok, Paid} = barrel_docdb:db_observed_version(Db),
{ok, [#{value := 750}], _} = barrel_design:query(Db, View,
    #{key_prefix => [<<"Ada">>], group_level => 1,
      freshness => {wait_for, Paid}, timeout_ms => 1000}).
```

Avant d’exporter un relevé, faites rattraper à la vue tout ce qui a été écrit jusqu’ici :

```erlang
{ok, #{instance_id := _, last_seq := _}} = barrel_design:refresh(Db, View),
{ok, #{last_seq := _}} = barrel_design:refresh(Db, View, #{timeout_ms => 5000}).
```

Un rafraîchissement vise la dernière écriture au moment de l’appel, réveille le worker de la vue et attend (1 seconde par défaut) ; des rafraîchissements concurrents partagent le travail, et une vue déjà à jour répond tout de suite. À l’expiration, vous obtenez `{error, {timeout, Reached}}` et l’indexation continue : `Reached` est le checkpoint atteint, `building` avant la fin de la première construction, ou `unknown` quand le worker n’a pas répondu à temps. Une requête dont l’attente de fraîcheur expire répond `{error, {timeout, #{reached => Reached}}}` (`#{}` quand le worker n’a pas répondu), sans continuation puisque rien n’a encore été lu.

## Sortir une nouvelle version

Modifiez le manifeste, augmentez sa `version` et installez-le de nouveau ; avec l’appel au démarrage ci-dessus, votre prochaine release s’en charge.

| Changement | Effet |
|---|---|
| `title`, `build`, `read_timeout_ms`, `max_reduce_values`, `max_reduce_bytes` | La vue garde ses lignes. |
| `select`, `key`, `value`, `reduce`, `map` (son module, son export ou ses champs), toute autre limite | La vue construit une nouvelle génération pendant que l’actuelle continue de répondre ; les lecteurs basculent quand la nouvelle l’a rattrapée. |

Une lecture qui parcourt déjà l’ancienne génération la garde jusqu’à sa dernière page. Les modules déjà stockés n’ont pas besoin d’être repassés ; un nouveau module doit l’être. `barrel_design:rebuild(Db, View)` reconstruit une vue de zéro sans nouvelle version.

## Supprimer un design

```erlang
ok = barrel_design:uninstall(Db, <<"receivables">>).
```

Cela arrête les vues du design et supprime leurs lignes. Un design publié est retiré à la place ([Publier](#publier-un-design-pour-les-autres-nœuds)).

## Construire une vue à sa première lecture

Une vue avec `build => on_first_read` n’est pas construite à l’installation. Jusqu’à sa première requête, son premier rafraîchissement ou sa première attente de fraîcheur, elle ne lit aucun flux et n’exécute aucun code invité ; seuls son worker inactif et son entrée de catalogue existent. La première requête répond `{error, {building, Checkpoint}}` et la démarre, et un rafraîchissement ou une attente la démarre et attend. Une fois démarrée, elle suit sa base comme n’importe quelle vue, redémarrages compris. `status/2` indique `dormant` jusque-là.

## Interroger une vue depuis BQL

Les vues sont une source BQL : `barrel_docdb:query/3`, `barrel:query/3` et les routes de requête HTTP et MCP les lisent donc :

```erlang
{ok, Rows, _} = barrel_docdb:query(Db,
    <<"SELECT v.id, v.key, v.value FROM view('receivables', 'open_by_customer') AS v "
      "WHERE v.key[0] = 'Ada' ORDER BY v.key">>),
{ok, Totals, _} = barrel_docdb:query(Db,
    <<"SELECT v.key, v.value FROM view('receivables', 'open_by_customer', group_level => 1) AS v">>).
```

Les égalités sur `v.key[0]`, `v.key[1]`, ... et une plage sur la partie suivante réduisent le parcours ; BQL vérifie quand même chaque condition. Passez `freshness` et `timeout_ms` (ou une `deadline` absolue) dans les options de la requête : une seule échéance couvre tout l’appel, toutes les pages qu’il lit comprises.

BQL pagine une requête à sa façon, avec des continuations BQL plutôt qu’avec des jetons de vue. Une requête peut être envoyée en flux, et donc reprendre, quand elle n’a pas d’`ORDER BY` ou trie par `v.key` croissant, et n’a ni `LIMIT`, ni `OFFSET`, ni `UNNEST`. Toute autre requête est matérialisée : BQL lit d’abord ses lignes, puis les trie ou les coupe.

| Appel | Requête en flux coupée par son échéance | Requête matérialisée coupée par son échéance |
|---|---|---|
| `barrel_docdb:query/3` | `{error, {timeout, #{rows := Rows, continuation := C}}}` quand elle a atteint une position d’où elle peut reprendre ; pas de `continuation` quand elle n’a pas progressé | `{error, {timeout, M}}`, jamais de continuation |
| `barrel:query_fold/5` | `{timeout, Acc, Meta}`, avec `continuation` dans `Meta` quand elle peut reprendre | `{error, {timeout, M}}` |

Repassez une continuation avec la même requête pour lire la suite ; une continuation donnée à une requête matérialisée répond `{error, {unsupported, continuation}}`. Un fold qui s’arrête au milieu d’une page reprend à la première ligne qu’il n’a pas utilisée : renvoyez `{stop, Acc}` quand vous avez utilisé la ligne reçue, `{stop_before, Acc}` quand vous ne l’avez pas utilisée.

## Ajouter une logique sur mesure avec Wasm

### Ce qu’est un module, et pourquoi un digest le nomme

Quand des chemins dans un document ne suffisent pas, pour un solde calculé à partir des lignes de facture ou une clé construite à partir de plusieurs champs, les lignes d’une vue viennent d’un petit programme que vous écrivez : un module WebAssembly. C’est un fichier d’octets, un binaire `.wasm` construit avec Zig, Rust ou n’importe quelle chaîne d’outils `wasm32`, ou du texte WAT que barrel_design encode pour vous.

Le design ne contient pas ces octets. Il nomme le module par le SHA-256 de ses octets, son digest (son empreinte, `module => Digest`), et vous passez les octets une seule fois, dans le troisième argument de `install/3` (`#{Digest => Bytes}`). C’est toujours le design que vous enregistrez ; le digest est la façon dont il désigne un code exact :

- **Les lignes correspondent toujours au code qui les a produites.** Le digest fait partie de la signature de la vue. Changez un seul octet du module et la vue construit une nouvelle génération ; construisez la même source vers les mêmes octets et ses lignes sont conservées.
- **Le design reste une donnée petite et lisible** que vous gardez dans votre code, que vous comparez d’une version à l’autre et que vous envoyez sur HTTP en JSON.
- **Une seule copie sert de nombreuses vues.** Plusieurs vues et designs peuvent nommer le même module. Il est stocké une fois par base et chargé une fois par nœud, et une nouvelle version de design qui garde son module ne le renvoie pas.
- **Rien ne s’exécute qui n’était pas prévu.** Quand un design est publié, chaque destinataire vérifie les octets de chaque module par rapport au digest de la déclaration signée avant d’exécuter quoi que ce soit.

Un simple nom comme `"invoice_balance"` pourrait plus tard désigner un autre code sans que personne ne s’en aperçoive ; un digest, non.

### Écrire un map

Un map est une fonction, exportée sous le nom `map`, qui s’exécute une fois par document sélectionné. La vue liste les champs dont elle a besoin, dans l’ordre (`fields`), et le map les lit par position :

- `field(slot, dest, capacity)` copie le champ numéro `slot` dans la mémoire de l’invité en CBOR et renvoie sa longueur, ou `-1` quand le document ne l’a pas ou qu’il a le mauvais type.
- `emit(key, key_len, value, value_len)` ajoute une ligne, à partir de CBOR dans la mémoire de l’invité (entiers, textes UTF-8, booléens, null et tableaux). Barrel ajoute l’id du document.

Ce map WAT émet `(customer, cents)` :

```wat
(module
  (import "barrel_v1" "field" (func $field (param i32 i32 i32) (result i32)))
  (import "barrel_v1" "emit" (func $emit (param i32 i32 i32 i32)))
  (memory (export "memory") 1 1)
  (func (export "map") (local $key i32) (local $value i32)
    ;; champ 0 (customer) à l'offset 0 ; pas de client, pas de ligne
    (local.set $key (call $field (i32.const 0) (i32.const 0) (i32.const 1024)))
    (if (i32.lt_s (local.get $key) (i32.const 0)) (then return))
    ;; champ 1 (cents) à l'offset 1024
    (local.set $value (call $field (i32.const 1) (i32.const 1024) (i32.const 16)))
    (if (i32.ge_s (local.get $value) (i32.const 0))
      (then (call $emit (i32.const 0) (local.get $key)
                        (i32.const 1024) (local.get $value))))))
```

Le CBOR d’un champ est déjà une clé ou une valeur valide : ce map copie donc les deux champs directement dans sa ligne.

### L’essayer

`preview` exécute une vue sur des documents d’exemple sans rien installer :

```erlang
Sales = #{select => <<"SELECT * FROM db WHERE type = 'sale'">>,
          map => #{fields => [{[<<"customer">>], text}, {[<<"cents">>], i64}]},
          key => #{type => text}, value => #{type => i64}, reduce => '_sum'},
{ok, Wat} = file:read_file("by_customer.wat"),
{ok, [#{id := <<"a">>, rows := [#{key := <<"Ada">>, value := 1250}]}]} =
    barrel_design:preview({wat, Wat}, Sales,
        [#{<<"id">> => <<"a">>, <<"type">> => <<"sale">>,
           <<"customer">> => <<"Ada">>, <<"cents">> => 1250}]).
```

### L’installer

À partir de WAT, `barrel_design:module/1` donne le digest et les octets qu’il représente. Les commentaires, la mise en page et les `$identifiers` ne changent pas le digest :

```erlang
{ok, Digest, _Bytes} = barrel_design:module({wat, Wat}),
SalesView = Sales#{map => #{module => Digest,
                            fields => [{[<<"customer">>], text}, {[<<"cents">>], i64}]}},
{ok, _} = barrel_design:install(Db,
    #{name => <<"sales">>, version => 1, views => #{<<"by_customer">> => SalesView}},
    #{Digest => {wat, Wat}}).
```

À partir d’un binaire, le digest est le SHA-256 du fichier :

```erlang
{ok, Wasm} = file:read_file("open_by_customer.wasm"),
Digest = crypto:hash(sha256, Wasm),
Open = #{select => <<"SELECT * FROM db WHERE type = 'invoice' AND status = 'open'">>,
         map => #{module => Digest,
                  fields => [{[<<"customer">>], text}, {[<<"due_on">>], text},
                             {[<<"line_cents">>], {array, i64}}]},
         key => [#{type => text, category => true}, #{type => text}],
         value => #{type => i64}, reduce => '_sum'},
{ok, _} = barrel_design:install(Db, #{name => <<"receivables">>, version => 2,
                                      views => #{<<"open_by_customer">> => Open}},
                                #{Digest => Wasm}).
```

Avec un map Wasm, les `key` et `value` de la vue ne donnent que des types : c’est le map qui les produit. Les types de champ sont `text`, `i64`, `bool`, `any`, `{array, text}` et `{array, i64}`.

### Construire un module avec Zig ou Rust

Toute chaîne d’outils qui produit un module `wasm32` autonome (freestanding) avec un export `map` convient. Avec Zig :

```sh
zig build-exe open_by_customer.zig -target wasm32-freestanding -O ReleaseSmall \
  -fno-entry --export=map --stack 16384 \
  --initial-memory=65536 --max-memory=65536 -femit-bin=open_by_customer.wasm
```

Pour Rust, la crate `barrel-v1` dans [`apps/barrel_design/guests/rust`](https://github.com/barrel-db/barrel/blob/main/apps/barrel_design/guests/rust/README.md) lit les champs, émet des lignes et écrit des reducers sans allouer. Sa chaîne d’outils est épinglée et ses builds ne dépendent pas de l’emplacement de l’arborescence : un module garde donc son digest d’un build à l’autre. [Écrire votre premier map Wasm en Rust](/fr/docs/guides/wasm-map-rust) modifie et reconstruit pas à pas le map de facturation.

### Limites

Un module n’est admis qu’avec les imports `barrel_v1` (`field` et `emit` pour les maps, `input` et `output` pour les reducers), une seule mémoire 32 bits bornée, et sans fonction de démarrage, SIMD, atomics, exceptions ni GC. Chaque document s’exécute dans une instance neuve sous ces limites, que le champ `limits` d’une vue peut changer :

| Limite | Par défaut | Plage |
|---|---:|---:|
| `fuel` | 50 000 | 1 à 10 000 000 |
| `timeout_ms` | 1 000 | 1 à 5 000 |
| `max_memory_pages` (64 Kio) | 1 | 1 à 16 |
| `max_rows` par document | 16 | 1 à 1 024 |
| `max_key_bytes`, `max_value_bytes` | 512, 256 | jusqu’à 1 024, 4 096 |
| `max_field_bytes` | 4 096 | jusqu’à 65 536 |
| `max_host_calls`, `max_depth`, `max_heap_words` | 256, 64, 262 144 | |
| `max_reduce_values`, `max_reduce_bytes` (le lot d’un reducer Wasm) | 64, 16 384 | 2 à 1 024, jusqu’à 65 536 |
| `read_timeout_ms` (l’échéance d’une lecture) | 5 000 | 1 à 60 000 |

Sur le nœud, `node_jobs` (la moitié des schedulers par défaut) et `db_jobs` (2 par défaut) plafonnent les tâches d’invité qui tournent en même temps, pour l’indexation, les aperçus et les reducers. `install/3` refuse les entrées trop grandes avant de les lire : au plus 16 modules, 4 Mio chacun et 16 Mio au total, et un manifeste d’au plus 256 Kio.

## Totaliser avec un reducer Wasm

Quand `_sum` et `_count` ne suffisent pas, une vue peut nommer un reducer, exporté par le module de son map ou par un autre. Il s’exécute quand la vue est lue, sur les lignes de chaque groupe :

```erlang
{ok, R, _} = barrel_design:module({wat, ReducerWat}),
View = #{select => <<"SELECT * FROM db WHERE type = 'sale'">>,
         key => #{path => [<<"customer">>], type => text},
         value => #{path => [<<"cents">>], type => i64},
         reduce => #{module => R, export => <<"reduce">>, value => #{type => i64}}},
{ok, _} = barrel_design:install(Db, #{name => <<"sales">>, version => 1,
                                      views => #{<<"by_customer">> => View}},
                                #{R => {wat, ReducerWat}}).
```

L’export prend un `i32`, `rereduce`. Il lit son lot avec `input(dest, capacity)`, un tableau CBOR de valeurs (ou de résultats partiels quand `rereduce` vaut 1), et donne son résultat une seule fois avec `output(ptr, len)`. Un appel feuille reçoit de 1 à `max_reduce_values` valeurs dans la limite de `max_reduce_bytes` ; un appel rereduce, de 2 à `max_reduce_values` résultats partiels. Les valeurs arrivent dans l’ordre de l’index (clé, id du document, ordre d’émission), et un reducer n’est jamais appelé avec zéro valeur : une plage sans lignes ne renvoie aucune ligne. Les résultats et les valeurs font au plus `max_value_bytes`, et `max_reduce_bytes` doit valoir au moins le double plus 16, pour que deux résultats partiels tiennent toujours dans un seul appel. Un reducer qui échoue fait échouer la lecture pour ce groupe avec `{error, {reduce_failed, Group, Why}}`.

Vérifiez un reducer avec `preview/4`, qui prend n’importe quelle vue, ses modules et des documents d’exemple, et indique les lignes par document et les groupes :

```erlang
{ok, #{docs := _, groups := Groups}} =
    barrel_design:preview(View, #{R => {wat, ReducerWat}}, SampleDocs, #{group_level => exact}).
```

Il calcule chaque groupe avec des lots de 1, 7 et `max_reduce_values` valeurs, combinés par deux et par `max_reduce_values`, et répond `{error, {inconsistent_reduce, Group, Results}}` quand les résultats diffèrent : une moyenne de moyennes, ou un comptage de résultats partiels. Il prend au plus 1 000 documents (`max_preview_docs`).

## Publier un design pour les autres nœuds

Sans publication, chaque nœud sert les designs installés sur lui. Publier permet à un nœud de proposer un design aux autres : il signe le design et écrit un document de déclaration (statement) qui se réplique avec la base, ses modules en pièces jointes. Chaque nœud destinataire ne l’installe que si sa propre configuration fait confiance à la clé pour ce nom de design et cette base source. Personne n’installe quoi que ce soit à la main sur un destinataire.

**1. Créez une clé de signature, une seule fois.**

```erlang
{Public, Private} = crypto:generate_key(eddsa, ed25519),
ok = file:write_file("/etc/barrel/design.key", binary:encode_hex(Private)),
binary:encode_hex(Public).   %% à donner à chaque nœud destinataire
```

Gardez le fichier de clé lisible uniquement par le nœud qui publie.

**2. Autorisez le nœud qui publie à signer.** `may_sign` liste, pour chaque base, les noms de design qu’il peut signer (`all` pour n’importe lequel) :

```erlang
%% sys.config du nœud qui publie
{barrel_design, [
    {publisher, #{key_id => <<"ops-2026">>,
                  private_key => {file, "/etc/barrel/design.key"},
                  may_sign => #{<<"invoices">> => [<<"receivables">>]}}}
]}
```

**3. Dites à chaque destinataire à qui faire confiance.** Chaque entrée nomme une clé, les designs qu’elle peut publier et les bases source depuis lesquelles elle peut publier :

```erlang
%% sys.config de chaque nœud destinataire
{barrel_design, [
    {published, #{trust => [#{key_id => <<"ops-2026">>,
                              public_key => <<"<the 64 hex characters from step 1>">>,
                              names => [<<"receivables">>],
                              dbs => [<<"invoices">>]}]}}
]}
```

**4. Publiez.** Cela installe aussi le design sur le nœud qui publie. Relancer le même appel est sans risque : il écrit la même déclaration.

```erlang
{ok, #{statement := _, state := active}} =
    barrel_design:install(Db, Design, Modules, #{publish => true}).
```

**5. Répliquez la base** comme vous le faites déjà ([Synchronisation](/fr/docs/guides/synchronization)). La déclaration et ses modules voyagent avec les documents.

**6. Vérifiez un destinataire.**

```erlang
{ok, #{<<"receivables">> := #{state := active, mark := #{version := 1}}}} =
    barrel_design:published(Db).
```

**7. Sortez une nouvelle version** avec le même appel et une version plus élevée, ou **retirez** celle qui tourne :

```erlang
ok = barrel_design:uninstall(Db, <<"receivables">>, #{withdraw => true}).
```

À savoir :

- `published/1` indique pour chaque nom `active`, `withdrawn`, `version_conflict`, `refused_by_policy`, `waiting_for_modules` ou `local_install`, avec sa version acceptée et sa provenance.
- Un destinataire suit la version la plus élevée à laquelle il fait confiance et ne revient jamais en arrière : une publication plus ancienne qui arrive après un retrait est ignorée, y compris après un redémarrage.
- Deux publications de confiance de la même version avec des contenus différents arrêtent le design sur chaque nœud qui voit les deux, quel que soit leur ordre d’arrivée. Pour vous en sortir, publiez une version plus élevée, ou retirez celle-ci ; supprimer l’une des deux ne suffit pas.
- Un nœud qui n’a pas encore reçu un retrait exécute l’ancienne publication jusqu’à ce qu’il le reçoive.
- Un nom installé localement et un nom publié ne se mélangent jamais. Une déclaration pour un nom installé localement est signalée `local_install`, et une installation ou une désinstallation locale d’un nom publié répond `{error, {published_design, Name}}`. Pour publier un nom que vous avez installé localement, désinstallez-le d’abord.
- Pour ne plus faire confiance à une clé, restreignez `published` et appelez `barrel_design:reconcile(Db)`. Quand l’appel revient, les vues de ses designs sont arrêtées, aucune tâche d’invité de ces designs ne tourne et aucune ne démarrera plus tard ; une lecture coupée par cette décision répond `{error, {unknown_view, Design, View}}`, ou `{error, stale_cursor}` quand elle reprenait. Un retrait et une désinstallation donnent la même garantie quand ils reviennent.
- Une déclaration est écrite une seule fois. Modifier ou supprimer un document de déclaration le cache seulement aux nœuds qui rejoignent plus tard ; les nœuds qui l’ont accepté gardent leur état. Sur HTTP, les deux nécessitent `admin`.

Le format de la déclaration, avec un vecteur de test, se trouve dans la [note d’architecture](https://github.com/barrel-db/barrel/blob/main/docs/architecture/wasm-views.md#the-statement).

## Sur HTTP

Construisez le serveur avec barrel_design (`rebar3 as design_server release -n barrel_server`, sur OTP 29) et `/db/:db/_design` installe, publie et lit les designs et leurs vues. L’image officielle de Barrel et ses archives tar sont construites sans barrel_design : leurs routes de design répondent 501. Installer du Wasm nécessite un principal global, la gestion nécessite `admin`, et les enregistrements propres à barrel_design ne sont jamais accessibles en écriture depuis l’extérieur. Voir le [guide REST](/fr/docs/guides/rest-server#designs-et-vues).

## Vérifier une vue

```erlang
{ok, #{generation := 1, status := complete, checkpoint := _, errors := 0,
       guest := #{guest_calls := _}, store_bytes := _}} = barrel_design:status(Db, View).
```

`status` vaut `dormant`, `building` ou `complete`. `errors` compte les documents dont le map a échoué, `rebuilding` apparaît pendant qu’une nouvelle génération se construit, et `stalled => #{id, attempts, generation}` tant qu’un lot est retenu après une expiration (dans `rebuilding` aussi, pour la génération en construction).

## Réglages

Tous sont facultatifs, sous `{barrel_design, [...]}` dans sys.config.

| Réglage | Par défaut | Effet |
|---|---|---|
| `data_dir` | `"data/barrel_design"` | Où vivent les magasins des vues, un répertoire par base. Pas dans le `data_dir` de barrel_docdb |
| `node_jobs` | la moitié des schedulers | Tâches d’invité qui tournent en même temps sur le nœud |
| `db_jobs` | 2 | Tâches d’invité qui tournent en même temps pour une base |
| `page_limit` | celui d’erlang_wasm | Budget de pages mémoire Wasm pour les invités, sur tout le nœud |
| `batch_size` | 64 | Changements qu’un indexeur mappe par lot |
| `cursor_ttl_ms` | 30000 | Combien de temps une lecture paginée inutilisée garde son snapshot |
| `max_cursors` | 256 | Lectures paginées gardées par base, les plus anciennes libérées d’abord |
| `max_preview_docs` | 1000 | Documents que prend un aperçu |
| `discover_ms` | 1000 | À quelle fréquence les bases ouvertes sont examinées pour y trouver des designs |
| `detach_ms` | 30000 | Combien de temps une base sans rien à suivre garde son processus de design |
| `statement_poll_ms` | 1000 | À quelle fréquence les déclarations de publication sont vérifiées |
| `reconcile_ms` | 5000 | Intervalle avant une nouvelle tentative pour une publication qui attend ses modules |
| `view_restart_ms` | 1000 | Pause avant de redémarrer un indexeur planté |
| `view_call_timeout_ms` | 30000 | Combien de temps une mise à niveau attend un indexeur avant de le remplacer |
| `poll_ms`, `idle_poll_ms` | 25, 250 | À quelle fréquence un indexeur cherche de nouveaux changements pendant qu’il rattrape son retard, puis une fois inactif |
| `publisher`, `published` | aucun | Clé de signature et liste de confiance, voir [Publier un design pour les autres nœuds](#publier-un-design-pour-les-autres-nœuds) |

## Notes

- Les designs sont stockés comme des documents locaux de la base : ils font partie de ses sauvegardes et ne sont jamais répliqués. Installez-les sur chaque nœud qui sert les vues, ou publiez-les.
- Un map qui échoue sur un document (un trap, le fuel, une limite) supprime les lignes de ce document et compte dans `errors` jusqu’à ce que le document ou le design change.
- Un appel qui dépasse `timeout_ms` n’est pas la faute du document, puisque le fuel borne son travail : la vue n’applique rien de ce lot et le réessaie après une pause qui double jusqu’à 5 secondes. Augmentez `timeout_ms` si un document a besoin de plus de temps. Seule cette génération attend : une nouvelle version se construit à côté entre-temps et prend le relais une fois qu’elle l’a rattrapée.
- Les clés se trient dans cet ordre : null, false, true, entiers, textes, tableaux ; les textes par leurs octets UTF-8, pas selon la collation d’une locale.
- Un document expiré quitte les lignes et les totaux dès qu’il expire, avant tout balayage TTL.
- Une base supprimée puis recréée sous le même nom, une base restaurée ou une branche repart d’un index vide.
- Une vue expose les données de chaque document qu’elle indexe. `query/3` et `refresh/3` prennent une fun `authorize` du nom de la base ; un serveur doit autoriser l’appelant à lire toute la base.
