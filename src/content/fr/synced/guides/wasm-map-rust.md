---
translation_of: src/content/synced/guides/wasm-map-rust.md
source_hash: "467e136875a13605"
title: "Écrire votre premier map Wasm en Rust"
description: "Ce guide part du map de facturation de Votre première vue, change une chose qu’il fait, le reconstruit et vérifie le résultat avec un aperçu avant qu’il n’arrive dans une vue. Lisez-le quand une vue a besoin d’une logique que les chemins du document ne peuvent pas exprimer et que vous voulez écrire cette logique en Rust."
source: "docs/guides/wasm-map-rust.md"
---

Ce guide part du map de facturation de [Votre première vue](/fr/docs/guides/design-views#votre-première-vue), change une chose qu’il fait, le reconstruit et vérifie le résultat avec un aperçu avant qu’il n’arrive dans une vue. Lisez-le quand une vue a besoin d’une logique que les chemins du document ne peuvent pas exprimer et que vous voulez écrire cette logique en Rust. Il vous faut le dépôt Barrel, Erlang/OTP 29 et rustup.

## Préparer le workspace Rust

Le workspace Cargo (l’ensemble de crates construites ensemble) dans `apps/barrel_design/guests/rust` contient `barrel-v1`, la crate qui donne à un map ses deux fonctions Barrel, et le map de facturation dans `examples/open-by-customer`. Sa chaîne d’outils est épinglée dans `rust-toolchain.toml` :

```sh
# depuis la racine du dépôt
cd apps/barrel_design/guests/rust
rustup toolchain install    # Rust 1.97.1 avec la cible wasm32-unknown-unknown
cargo build --release
```

Le map de facturation se trouve maintenant dans `target/wasm32-unknown-unknown/release/open_by_customer.wasm`. Le fichier `.cargo/config.toml` du workspace donne à chaque module une seule page fixe de 64 Kio de mémoire, la limite par défaut d’une vue.

## Lire le map de départ

La liste `fields` de la vue décide de ce que le map peut lire, et dans quel emplacement. Le map demande un champ par sa position dans cette liste :

| Emplacement | Entrée `fields` de la vue | Dans `examples/open-by-customer/src/lib.rs` |
|---|---|---|
| 0 | `{[<<"customer">>], text}` | `field(CUSTOMER, ...)` |
| 1 | `{[<<"due_on">>], text}` | `field(DUE_ON, ...)` |
| 2 | `{[<<"line_cents">>], {array, i64}}` | `field(LINE_CENTS, ...)` |

```rust
const CUSTOMER: u32 = 0;
const DUE_ON: u32 = 1;
const LINE_CENTS: u32 = 2;

let Some(customer) = field(CUSTOMER, &mut customer_buf) else { return };
let Some(due_on) = field(DUE_ON, &mut due_buf) else { return };
let Some(lines) = field(LINE_CENTS, &mut lines_buf) else { return };
```

`field` copie le champ dans le tampon en CBOR. Il renvoie `None` quand le document n’a pas le champ ou que le champ a un autre type que son entrée dans `fields`, et le map rend alors la main sans ligne. Le map additionne les montants des lignes de facture dans `cents`, construit la clé `[customer, due_on]` à partir des deux textes et appelle `emit(key, value)` une seule fois. Une panique (panic) déclenche un trap : le document n’obtient aucune ligne, et l’erreur est comptée dans `status/2`.

## Changer un comportement

Une facture soldée, dont la somme des lignes de facture vaut zéro, ne doit rien, et sa ligne n’ajoute rien à un solde. Faites en sorte que le map l’ignore. Dans `examples/open-by-customer/src/lib.rs`, ajoutez trois lignes de code juste après le calcul de `cents` :

```rust
    let cents = i64::try_from(balance).unwrap_or_else(|_| trap());
    // une facture soldée ne doit rien : aucune ligne pour elle
    if cents == 0 {
        return;
    }
```

Puis reconstruisez, dans le workspace :

```sh
cargo build --release
```

## Le vérifier avec un aperçu

Gardez ouvert le shell Erlang de [Votre première vue](/fr/docs/guides/design-views#votre-première-vue) : cette étape réutilise sa vue `Open` et sa fonction `Invoice`. Chargez le module que vous avez construit et prévisualisez-le sur la première facture d’Ada et sur une facture soldée :

```erlang
{ok, Changed} = file:read_file(os:getenv("BARREL") ++
    "/apps/barrel_design/guests/rust/target/wasm32-unknown-unknown/release/open_by_customer.wasm").
barrel_design:preview({wasm, Changed}, Open,
    [Invoice(<<"inv-102">>, <<"2026-12-01">>, [1250, 750, -200]),
     Invoice(<<"inv-103">>, <<"2026-12-20">>, [500, -500])]).
```

```
{ok,[#{id => <<"inv-102">>,selected => true,
       rows => [#{value => 1800,key => [<<"Ada">>,<<"2026-12-01">>]}]},
     #{id => <<"inv-103">>,selected => true,rows => []}]}
```

La première facture d’Ada donne toujours 1 800, et la facture soldée ne donne aucune ligne. Le module fourni avec le dépôt donne à inv-103 une ligne de valeur 0 : le `rows` vide montre donc que c’est votre code qui s’est exécuté. (La sortie vient d’une exécution de ces lignes de code.)

## L’utiliser dans une vue

Le module modifié a d’autres octets, donc un autre digest. Installez-le dans une nouvelle version du design, dans le même shell :

```erlang
NewDigest = crypto:hash(sha256, Changed).
{ok, #{version := 2, outcome := installed}} = barrel_design:install(Db,
    Design#{version => 2,
            views => #{<<"open_by_customer">> =>
                           Open#{map => #{module => NewDigest, fields => Fields}}}},
    #{NewDigest => Changed}).
```

La signature de la vue inclut le digest : elle construit donc une nouvelle génération à partir des documents actuels, et l’ancienne continue de répondre jusqu’à ce que la nouvelle l’ait rattrapée. Voir [Sortir une nouvelle version](/fr/docs/guides/design-views#sortir-une-nouvelle-version).

## Notes

- Pour revenir à l’exemple fourni, lancez `git restore examples/open-by-customer/src/lib.rs` dans le workspace.
- Pour un map à vous, copiez `examples/open-by-customer` dans un nouveau répertoire, renommez son paquet et ajoutez-le à `members` dans le `Cargo.toml` du workspace.
- Un reducer exporte `reduce` au lieu de `map` : voir `examples/sum-reduce` et [Totaliser avec un reducer Wasm](/fr/docs/guides/design-views#totaliser-avec-un-reducer-wasm).
- Les fonctions qu’un module peut importer, et les limites de fuel, de temps et de mémoire sous lesquelles s’exécute chaque appel, se trouvent dans [Limites](/fr/docs/guides/design-views#limites).
