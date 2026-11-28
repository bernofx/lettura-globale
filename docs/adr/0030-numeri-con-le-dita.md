# ADR 0030 — Numeri con le dita

## Stato

Approvato e implementato. Le cinque illustrazioni della prima versione sono distribuite con l’app.

## Il turno

Il bambino vede una cifra grande da 1 a 5 sopra le carte. Se l’adulto abilita «Pronuncia il numero», all’inizio del turno sente quel numero in italiano, nel rispetto del volume di sessione. Per esempio, vede **3**, sente «tre» e sceglie tra una mano che mostra cinque dita, una che ne mostra tre e una che ne mostra due. Le carte hanno la stessa dimensione e mostrano soltanto il gesto. L’attività misura il riconoscimento visivo. L’adulto può invitare il bambino a riprodurre il gesto.

| Uno | Due | Tre | Quattro | Cinque |
| --- | --- | --- | --- | --- |
| ![Pollice aperto di lato, altre quattro dita piegate](../../public/images/fingers/v1/mano-1.webp) | ![Pollice e indice](../../public/images/fingers/v1/mano-2.webp) | ![Pollice, indice e medio](../../public/images/fingers/v1/mano-3.webp) | ![Quattro dita con il mignolo piegato](../../public/images/fingers/v1/mano-4.webp) | ![Mano aperta](../../public/images/fingers/v1/mano-5.webp) |

Le cinque illustrazioni mostrano la stessa mano, orientata nello stesso verso, con il conteggio a partire dal pollice. Fonte e autore delle cinque immagini: OpenAI ImageGen, 28 novembre 2026. Licenza registrata come per le illustrazioni generate del catalogo: «Uso interno del progetto».

## Configurazione e conduzione

- **Turni** da 1 a 50, inizialmente 6.
- **Numero di distrattori** da 1 a 4, inizialmente 2. Ogni turno estrae altrettanti numeri distinti tra i quattro diversi dal bersaglio. Si aggiunge sempre la carta corretta. Con 1 distrattore si vedono 2 carte, con 4 si vedono tutte e 5.
- **Pronuncia il numero** inizialmente attiva, disattivabile anche se il volume generale è acceso.
- Mescolare i bersagli in gruppi da cinque senza ripetizioni, evitando anche la ripetizione immediata fra gruppi. Mescolare separatamente le carte. Memorizzare le opzioni all’avvio della sessione e conservarle al nuovo tentativo e alla ripresa. Il comando esplicito del terapista per rimescolare può cambiarne l’ordine.
- Riutilizzare feedback, primo tentativo, correzioni, aiuti e avanzamento del motore di sessione. Prevedere avvio rapido, catalogo, copie di sequenza, riepilogo dall’occhio e anteprime pubbliche. Su telefono anche cinque carte devono rimanere intere e raggiungibili da touch e tastiera nei tre temi.

## Cinque carte su telefono

Su telefono in verticale, con quattro distrattori disporre le cinque carte su due colonne: due nella prima riga, due nella seconda e l’ultima centrata. Ogni posizione ha la stessa area di tocco. Anche la quinta può ospitare la risposta corretta. Lasciare 12 px fra carte adiacenti e mantenere visibili cifra e feedback. I due distrattori predefiniti offrono un punto di partenza con tre scelte. Se l’adulto sceglie quattro distrattori, anche il telefono mostra tutte le alternative.

Nel prototipo statico, con cinque immagini caricate e senza scorrimento, Chromium misura carte da 142 × 120 px in una finestra da 320 × 568 e da 177 × 177 px a 390 × 844. Le misure riguardano il prototipo. Per la PR applicativa verificare la schermata completa, inclusi controlli di sessione, feedback e spazio disponibile nel browser mobile.

[Anteprima da 320 px](0030-dita/anteprima-320.webp) · [Anteprima da 390 px](0030-dita/anteprima-390.webp)

## Modello proposto e compatibilità

Lo snapshot distingue il tipo semantico `finger-counting` e contiene numero di turni, numero di distrattori e pronuncia. In D1 la migrazione 0004 limita i valori di `exercises.kind` e `session_items.kind`. In entrambe le tabelle usare il valore fisico ammesso `recognition` e la colonna `semantic_kind` aggiunta dalla 0012. Usare `rounds`, `distractor_count` (CHECK storico da 1 a 4) e `auto_pronounce` con `auto_pronounce_configured` della 0006 per distinguere il silenzioso esplicito. Bastano le colonne già distribuite. Il rilascio previsto riguarda soltanto la nuova tipologia.

Il turno conserva cifra bersaglio, opzioni nell’ordine mostrato, etichette e percorsi versionati dei cinque asset locali. Nel contenuto storico usare i ruoli esistenti `target` e `option`, con riferimento Libreria nullo. Le risposte hanno identificatori stabili da `fingers:1` a `fingers:5`. In Progressi e CSV esporre «Numeri con le dita», cifra richiesta e gesto scelto, distinguendo il primo tentativo dalle correzioni. Tenere questi risultati separati dalle acquisizioni di vocabolario e da Numero quantità. Una nuova sessione userà l’ultima configurazione. La sessione già avviata conserverà i turni preparati.

Le immagini saranno distribuite con l’app e precaricate per l’uso offline. Anche il link condiviso userà gli stessi asset, accessibili senza login, e le normali regole dell’anteprima senza registrazione dei risultati. Si applicano i permessi già previsti per esercizi e copie.

## Verifiche per la PR applicativa

Con dati sintetici provare tutti i cinque bersagli per ciascuno dei quattro conteggi di distrattori, l’unicità della risposta, il mescolamento, la pronuncia attiva e disattiva al primo turno, il ripristino e le copie di sequenza. Verificare il round-trip di configurazione, turni e tentativi su D1 locale dalle migrazioni distribuite. Provare un errore seguito da correzione, lo storico e il CSV anche dopo la modifica del modello. Controllare l’anteprima da anonimo, l’uso offline delle cinque immagini, il pannello adulto e la disposizione con due e cinque carte su telefono.
