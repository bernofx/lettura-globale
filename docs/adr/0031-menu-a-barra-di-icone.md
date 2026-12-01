# ADR 0031 — Menu a barra di icone

## Stato

Approvato su richiesta del 30 novembre 2026. La conservazione per dispositivo può diventare sincronizzata con un ADR successivo.

## Contesto

Su tablet e computer il menu principale è una colonna laterale; tra 761 e 1040 px è nascosto dietro il pulsante del menu. È stata chiesta un’alternativa: una barra orizzontale di icone al centro della pagina, con un’animazione al passaggio del mouse, posizionabile in alto o in basso.

## Decisione

- In Impostazioni → Aspetto, pannello «Menu principale», l’adulto sceglie **Laterale** (predefinito) o **Barra di icone**. Con la barra sceglie anche **In alto** (predefinito, anche quando il valore manca) o **In basso**.
- La preferenza vale da 761 px in su. Sul telefono restano il menu a scomparsa e la barra inferiore degli stili Studio e Giocoso. La barra e il menu laterale si nascondono già in «Pronti?». Tornando alla configurazione con «Indietro» si ripristina la navigazione.
- Il markup del menu è unico: `<html>` riceve `data-nav="sidebar|dock"` e `data-dock="top|bottom"`; la disposizione sta in `app/globals.css` e le varianti degli stili in `app/interface-styles.css`. In alto la barra sta sotto l’intestazione; quando si scorre oltre 56 px (si ripristina sotto 24 px) una versione compatta, senza nomi visibili, entra al centro dell’intestazione e resta fissa (`data-dock-compact`). Nell’intestazione compatta si nascondono il numero di versione e la scritta dello stato cloud (resta il pallino); con un aggiornamento disponibile resta il pulsante «Aggiorna». Fino a 1040 px il profilo del bambino si riduce all’avatar e la barra parte subito dopo; oltre, la barra è centrata e il profilo si ferma prima di essa, troncando il nome. Il nome della voce compare in un fumetto con mouse o tastiera e resta leggibile dai lettori di schermo. Nelle pagine con «Torna alla scelta del profilo» la barra non entra nell’intestazione; in basso resta fissa e la pagina riceve uno spazio finale corrispondente.
- Ogni voce è un riquadro arrotondato con l’icona e il nome sotto; la voce attiva ha il riquadro pieno e un puntino. «Esci» è separato a destra. Con un puntatore fine l’icona sotto il mouse raggiunge il 135% in 120 ms e quelle vicine un po’ meno; testo e area di clic restano fermi; al tocco c’è solo una leggera pressione. Con «riduci movimento» non c’è animazione.
- La scelta è salvata nel `localStorage` del dispositivo (`lg-navigation-layout`), non nello snapshot cloud né in D1: lo stesso account può preferire il menu laterale sul tablet e la barra sul computer. Valori sconosciuti tornano a `{ mode: "sidebar", dockPosition: "top" }` (`hydrateNavigationLayout`). Nessuna migrazione e nessun nuovo `CHECK`.

- L’ingrandimento al passaggio del mouse segue il puntatore in uso, non quello principale del dispositivo: `<html data-pointer="mouse|touch">` si aggiorna con `pointermove` e `pointerdown`. Un tablet con mouse ottiene l’effetto; al primo tocco si spegne, così nessuna icona resta ingrandita.

## Conseguenze

- Il cambio è immediato e non tocca i dati dei bambini.
- Su un nuovo dispositivo si riparte dal menu laterale.
