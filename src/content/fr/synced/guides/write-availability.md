---
translation_of: src/content/synced/guides/write-availability.md
source_hash: "2949ef3bfb5b02f3"
title: "Écritures pendant le redémarrage d’une base"
description: "Chaque base a un seul processus writer. Quand il plante, son superviseur le redémarre, et une écriture qui arrive entre-temps ne peut pas être appliquée. Depuis barrel_docdb 3.2, cette écriture renvoie une erreur au lieu de provoquer la sortie (exit) de votre processus. Lisez ce guide si vous traitez les erreurs d’écriture, relancez des écritures, ou faites tourner un service qui doit rester disponible pendant le redémarrage d’une base."
source: "docs/guides/write-availability.md"
---

Chaque base a un seul processus writer, celui qui applique toutes ses
écritures. Quand il plante, son superviseur le redémarre, et une écriture qui
arrive entre-temps ne peut pas être appliquée. Depuis barrel_docdb 3.2, cette
écriture renvoie une erreur au lieu de provoquer la sortie (exit) de votre
processus. Lisez ce guide si vous traitez les erreurs d’écriture, relancez des
écritures, ou faites tourner un service qui doit rester disponible pendant le
redémarrage d’une base.

## Ce que vous recevez en retour

Une écriture (`put_doc`, `put_docs`, `delete_doc`, `resolve_conflict`,
`put_local_doc`, `delete_local_doc`, les écritures de pièces jointes et les
autres fonctions d’écriture) renvoie l’un des résultats suivants :

| Résultat | Signification |
|---|---|
| `{error, unavailable}` | Le writer est mort pendant l’appel, ou n’a pas encore redémarré. |
| `{error, timeout}` | Le writer n’a pas répondu à temps. |
| `{error, {db_failed, Reason}}` | Le writer a planté plus de 3 fois en 60 secondes ; la base reste arrêtée jusqu’à ce que vous la rouvriez. |
| `{error, db_restarted}` | Un envoi de pièce jointe a rencontré un redémarrage du writer (comportement inchangé). |

Les lectures ne sont pas concernées : elles ne passent jamais par le writer.

Une sortie qui ne vient pas du writer de la base n’est pas interceptée. Un bug
dans votre propre code plante toujours comme avant.

## Relancer une écriture

`unavailable` et `timeout` ne vous disent pas si l’écriture a été appliquée :
le writer peut valider un lot et mourir avant de répondre. Relancez avec la
révision à partir de laquelle vous avez écrit, pour qu’une écriture déjà passée
réponde `conflict` au lieu d’écrire deux fois :

```erlang
put_with_retry(Db, Doc, 0) ->
    barrel_docdb:put_doc(Db, Doc);
put_with_retry(Db, Doc, N) ->
    case barrel_docdb:put_doc(Db, Doc) of
        {error, E} when E =:= unavailable; E =:= timeout ->
            timer:sleep(100),
            put_with_retry(Db, Doc, N - 1);
        Other ->
            Other
    end.

{ok, #{<<"_rev">> := Rev}} = barrel_docdb:get_doc(Db, <<"cfg">>, #{}),
put_with_retry(Db, #{<<"id">> => <<"cfg">>, <<"_rev">> => Rev, <<"v">> => 2}, 5).
```

Une création n’a pas besoin de `_rev` : une création relancée qui est déjà
passée répond aussi `conflict`, puisque le document existe désormais. Une
écriture avec `_observed` au lieu de `_rev` ne répond jamais `conflict` (elle
garde les versions concurrentes comme versions sœurs), donc la relancer peut
ajouter une seconde version.

## Notes

- `{error, {db_failed, _}}` ne disparaît pas en relançant. Rouvrez la base avec
  `reopen_db/1` une fois que vous savez pourquoi elle a échoué.
- Le code qui interceptait les sorties autour des écritures continue de
  fonctionner, mais il reçoit maintenant des tuples d’erreur à la place.
