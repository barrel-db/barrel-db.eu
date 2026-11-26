---
translation_of: src/content/synced/guides/cluster-replication.md
source_hash: "bc250ebde63931b2"
title: "Répliquer au sein d’un cluster Erlang"
description: "Quand vos nœuds forment déjà un cluster Erlang, une base sur un nœud peut se répliquer avec une base sur un autre nœud par Erlang distribué : pas de HTTP, pas de barrel_server, pas d’URL. Lisez ce guide quand votre application embarque barrel_docdb sur plusieurs nœuds connectés et que chaque nœud garde sa propre copie d’une base."
source: "docs/guides/cluster-replication.md"
---

Quand vos nœuds forment déjà un cluster Erlang, une base sur un nœud peut se
répliquer avec une base sur un autre nœud par Erlang distribué : pas de HTTP,
pas de `barrel_server`, pas d’URL. Lisez ce guide quand votre application
embarque barrel_docdb sur plusieurs nœuds connectés et que chaque nœud garde sa
propre copie d’une base. Pour répliquer entre sites ou avec des nœuds hors du
cluster, utilisez plutôt la [réplication HTTP](/fr/docs/guides/synchronization).

## Ce que c’est

Le point d’accès (endpoint, l’extrémité de la réplication) d’une base située
sur un autre nœud est une map :

```erlang
#{node => 'app@10.0.0.2', db => <<"config">>}      %% facultatif : timeout => Ms (30000 par défaut)
```

Le transport (`barrel_rep_transport_dist`) exécute chaque appel sur le nœud qui
possède la base, via `erpc`. La réplication fonctionne comme sur HTTP : vecteurs
de versions, même gagnant et mêmes conflits sur chaque nœud, checkpoints,
filtres, pièces jointes. Les pièces jointes circulent un morceau par message,
chacun acquitté, si bien qu’une grosse pièce jointe ne bloque jamais la
connexion.

Elle fonctionne sur le support de distribution de votre cluster, quel qu’il
soit : distribution TCP, TLS ou QUIC.

## Garder deux nœuds synchronisés

Démarrez une seule tâche continue sur l’un des nœuds. Avec `direction => both`,
elle fait push et pull :

```erlang
{ok, _} = barrel_docdb:create_db(<<"config">>),          %% sur les deux nœuds
{ok, TaskId} = barrel_rep_tasks:start_task(#{
    source => <<"config">>,
    target => #{node => 'app@10.0.0.2', db => <<"config">>},
    mode => continuous,
    direction => both
}).
```

La base cible doit exister sur l’autre nœud ; elle y est ouverte si elle est
fermée. Avec trois nœuds ou plus, démarrez une tâche depuis chaque nœud vers
chaque autre nœud avec lequel il doit échanger, ou depuis un nœud central vers
tous les autres nœuds.

Les changements côté local réveillent la tâche immédiatement. Les changements
sur l’autre nœud la réveillent aussi : la tâche s’abonne au flux de changements
de ce nœud, et passe au polling si l’abonnement disparaît.

## Répliquer une seule fois

```erlang
{ok, #{docs_written := N}} =
    barrel_rep:replicate(<<"config">>, #{node => 'app@10.0.0.2', db => <<"config">>},
                         #{target_transport => barrel_rep_transport_dist}).
```

## Quand un nœud disparaît

Une tâche continue reste active : chaque appel vers le nœud perdu échoue avec
`{error, {transport, noconnection}}`, la tâche l’enregistre dans `last_error`
et temporise (de 1 s à 60 s). Une fois le nœud reconnecté, la tâche reprend
depuis son checkpoint et les écritures faites entre-temps passent.

La tâche ne connecte pas les nœuds. C’est le rôle de la configuration de votre
cluster (`net_kernel:connect_node/1`, une bibliothèque de découverte).

## Faire tourner le cluster sur QUIC

Le `quic_dist` d’erlang_quic fait passer la distribution par QUIC, avec
TLS 1.3. Ajoutez `quic` à votre release, puis sur chaque nœud :

`vm.args` :

```
-name app@10.0.0.1
-setcookie a-long-random-cookie
-proto_dist quic
-epmd_module quic_epmd
-start_epmd false
-quic_dist_port 4433
-quic_dist_cert /etc/app/cert.pem
-quic_dist_key /etc/app/key.pem
```

`sys.config` :

```erlang
{quic, [{dist, [{cert_file, "/etc/app/cert.pem"},
                {key_file, "/etc/app/key.pem"},
                {cacert_file, "/etc/app/ca.pem"},
                {verify, verify_peer},
                {discovery_module, quic_discovery_static},
                {nodes, [{'app@10.0.0.1', {"10.0.0.1", 4433}},
                         {'app@10.0.0.2', {"10.0.0.2", 4433}}]}]}]}
```

Avec `verify_peer`, le certificat de chaque nœud doit être signé par l’autorité
de certification de `cacert_file`, porter les deux usages TLS serveur et
client, et nommer son hôte dans un SAN IP ou DNS. La tâche de réplication est
la même que plus haut.

## Notes

- **Confiance.** Les nœuds qui partagent le cookie peuvent tout faire les uns
  sur les autres, réplication comprise. Il n’y a pas de droits par base sur
  Erlang distribué. Utilisez un cookie long et aléatoire, et la distribution
  TLS ou QUIC entre hôtes.
- **Points d’accès dans les documents de tâche.** Le point d’accès ne contient
  aucun secret, et le document de tâche le stocke tel quel.
- **Sauvegardes.** Un nœud restauré depuis une sauvegarde est un nouvel
  auteur : ses pairs le resynchronisent au lieu de reprendre là où ils
  s’étaient arrêtés. Voir [Sauvegarder et restaurer](/fr/docs/guides/backup).
