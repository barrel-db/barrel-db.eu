---
translation_of: src/content/synced/guides/backup.md
source_hash: "a006774434679d39"
title: "Sauvegarder et restaurer une base de données"
description: "Une sauvegarde est une copie des documents et des pièces jointes d’une base de données à un instant donné, prise pendant que la base reste ouverte et continue d’accepter des écritures. Une restauration refait une base de données à partir d’une sauvegarde, sous le même nom ou sous un nouveau."
source: "docs/guides/backup.md"
---

Une sauvegarde est une copie des documents et des pièces jointes d’une base de
données à un instant donné, prise pendant que la base reste ouverte et continue
d’accepter des écritures. Une restauration refait une base de données à partir
d’une sauvegarde, sous le même nom ou sous un nouveau. Lisez ce guide quand vous
planifiez les sauvegardes d’un nœud, quand vous récupérez après la perte d’un
disque, ou quand vous copiez une base pour démarrer un nouveau nœud à partir
d’elle.

## Ce que contient une sauvegarde

Une sauvegarde est un répertoire :

```
notes-20261115/
  docs/            le magasin de documents (fichiers RocksDB)
  attachments/     les blobs des pièces jointes (absent avec le backend `none`)
  CRYPTO           présent quand la base est chiffrée
  MANIFEST.json    ce qu’est la sauvegarde, et la taille et le sha256 de chaque fichier
```

Elle contient toutes les écritures que la base a appliquées avant `backup_hlc`,
un instant que fixe son writer (le processus qui applique ses écritures), et
aucune après. Les documents, les conflits, les versions passées dans la fenêtre
de rétention, les documents locaux et les pièces jointes sont tous inclus.

Le répertoire est construit sous un nom temporaire puis renommé une fois le
manifeste écrit : un répertoire de sauvegarde qui existe est une sauvegarde
complète. Une base chiffrée reste chiffrée dans sa sauvegarde.

## Sauvegarder depuis Erlang

```erlang
{ok, #{dir := Dir, backup_hlc := Hlc}} =
    barrel_docdb:backup_db(<<"notes">>, "/backups/notes-20261115").
```

Le répertoire cible ne doit pas exister. Sur le système de fichiers de la base
elle-même, les fichiers sont des liens physiques (hard links) : une sauvegarde
prend donc peu de temps et d’espace jusqu’à ce que la base évolue ; sur un
autre système de fichiers, ils sont copiés.

## Restaurer depuis Erlang

```erlang
{ok, Pid} = barrel_docdb:restore_db("/backups/notes-20261115", <<"notes_copy">>).
```

Les sommes de contrôle sont vérifiées avant que quoi que ce soit soit mis en
place. Le nom doit être libre : pour restaurer à la place d’une base perdue,
supprimez-la d’abord, ou restaurez sur un nœud qui ne l’a pas.

```erlang
ok = barrel_docdb:delete_db(<<"notes">>),
{ok, _} = barrel_docdb:restore_db("/backups/notes-20261115", <<"notes">>).
```

Les options sont celles de `create_db/2`. Par défaut, `retention_period` reprend
celle de la sauvegarde. Une sauvegarde chiffrée demande le fournisseur de clé
qui a ouvert la base source :

```erlang
{ok, _} = barrel_docdb:restore_db(Dir, <<"vault">>,
                                  #{encryption => #{provider => my_keys}}).
```

## Sauvegarder un nœud en marche avec barrel-backup

La release barrel_server fournit `bin/barrel-backup`. Le script se connecte au
nœud en marche et lui demande de faire le travail : chaque chemin est donc un
chemin sur le nœud.

```console
$ bin/barrel-backup create /backups --all        # ou : create /backups notes tasks
$ bin/barrel-backup list /backups                 # les plus récentes d’abord : db, stamp, backup_hlc, bytes
$ bin/barrel-backup restore /backups/notes/20261115T020000Z notes_copy
$ bin/barrel-backup prune /backups --keep 7       # garde les 7 plus récentes par base
```

`create` écrit `/backups/<db>/<UTC stamp>/`. `--all` couvre toutes les bases du
répertoire de données du nœud, ouvertes ou non. La commande s’arrête au premier
échec, affiche la base et la raison, et sort avec le code 1 : vous pouvez donc
la lancer depuis cron :

```
0 2 * * *  /opt/barrel/bin/barrel-backup create /backups --all && /opt/barrel/bin/barrel-backup prune /backups --keep 7
```

Sur un nœud barrel_server, les bases sont des bases barrel, et `barrel-backup`
les sauvegarde avec leur magasin de vecteurs (voir
[les sauvegardes de barrel](/fr/docs/guides/embedding#sauvegarder-et-restaurer)).
Une base en mode enregistrement reconstruit son index à partir de ses
embeddings stockés quand elle est restaurée.

Dans Docker, la même commande est `barrel backup` :

```console
$ docker exec barrel barrel backup create /data/backups --all
```

Placez `/data/backups` sur un volume, ou copiez-le hors de l’hôte.

## barrel-backup et la distribution

Le script lit le nom du nœud, le cookie et les options de distribution dans le
`vm.args` du nœud, et charge son `sys.config`. Il les cherche dans cet ordre :
`BARREL_VMARGS` et `BARREL_SYS_CONFIG`, puis `VMARGS_PATH` et
`RELX_CONFIG_PATH`, puis `/etc/barrel/`, puis les fichiers de la release
elle-même.

Il fonctionne que le nœud utilise la distribution TCP, TLS ou QUIC. Sur un nœud
QUIC (`-proto_dist quic`), il ouvre son propre point d’accès QUIC sur un port
libre et présente le certificat et la clé du nœud, pris dans `-quic_dist_cert`
et `-quic_dist_key`. Avec `{verify, verify_peer}`, le nœud doit faire confiance
à ce certificat, ce qui est le cas puisque c’est le sien. Pour en présenter un
autre :

```console
$ BARREL_BACKUP_CERT=/etc/barrel/backup.pem BARREL_BACKUP_KEY=/etc/barrel/backup.key \
    bin/barrel-backup list /backups
```

Le certificat doit permettre à la fois l’usage TLS serveur et l’usage TLS
client, et porter un SAN IP pour l’hôte quand le nœud le vérifie.

## Notes

- **Une base restaurée est un nouvel auteur.** Elle reçoit un nouvel
  identifiant de source (source id), et n’écrit donc jamais sous l’identité de
  la base dont elle vient, ni sous celle des répliques de cette base. Les
  checkpoints de réplication copiés avec elle ne correspondent plus : ses
  pairs la resynchronisent depuis le début, ou depuis la fenêtre de rétention.
- **Rétention.** Le premier passage de purge après une restauration compte à
  partir de l’instant de la restauration. Une sauvegarde plus ancienne que la
  période de rétention perd les versions passées qui la dépassent.
- **Branches.** On ne peut pas créer de branche d’une base restaurée sous un
  nouveau nom (`branch_db/3` répond `cannot_branch_a_branch`). Restaurez-la
  sous son nom d’origine pour en créer une.
- **Pièces jointes S3.** Une base dont les pièces jointes vivent dans S3 est
  refusée (`unsupported_att_backend`) : les objets ne sont pas sur le nœud.
  Sauvegardez le bucket avec les outils de votre fournisseur de stockage.
- **Erreurs.** `backup_dir_exists`, `db_exists`, `corrupt_backup` (avec les
  fichiers qui ne correspondent pas), `not_a_backup` (pas de manifeste, comme
  pour une sauvegarde interrompue), `bad_manifest`.
