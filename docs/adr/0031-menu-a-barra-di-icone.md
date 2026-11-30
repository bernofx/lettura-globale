# ADR 0031 — Menu a barra di icone

## Stato

Approvato su richiesta del 30 novembre 2026. La conservazione per dispositivo può diventare sincronizzata con un ADR successivo.

## Contesto

Su tablet e computer il menu principale è una colonna laterale; tra 761 e 1040 px è nascosto dietro il pulsante del menu. È stata chiesta un’alternativa: una barra orizzontale di icone al centro della pagina, con un’animazione al passaggio del mouse, posizionabile in alto o in basso.

## Decisione

- In Impostazioni → Aspetto, pannello «Menu principale», l’adulto sceglie **Laterale** (predefinito) o **Barra di icone**. Con la barra sceglie anche **In alto** (predefinito, anche quando il valore manca) o **In basso**.
- La preferenza vale da 761 px in su. Sul telefono restano il menu a scomparsa e la barra inferiore degli stili Studio e Giocoso. In sessione la barra è nascosta come il menu laterale.
- Il markup del menu è unico: `<html>` riceve `data-nav="sidebar|dock"` e `data-dock="top|bottom"`; la disposizione sta in `app/globals.css` e le varianti degli stili in `app/interface-styles.css`. In alto la barra scorre con la pagina sotto l’intestazione; in basso resta fissa e la pagina riceve uno spazio finale corrispondente.
- Ogni voce è un riquadro arrotondato con l’icona e il nome sotto; la voce attiva ha il riquadro pieno e un puntino. «Esci» è separato a destra. Con un puntatore fine l’icona sotto il mouse raggiunge il 135% in 120 ms e quelle vicine un po’ meno; testo e area di clic restano fermi; al tocco c’è solo una leggera pressione. Con «riduci movimento» non c’è animazione.
- La scelta è salvata nel `localStorage` del dispositivo (`lg-navigation-layout`), non nello snapshot cloud né in D1: lo stesso account può preferire il menu laterale sul tablet e la barra sul computer. Valori sconosciuti tornano a `{ mode: "sidebar", dockPosition: "top" }` (`hydrateNavigationLayout`). Nessuna migrazione e nessun nuovo `CHECK`.

## Conseguenze

- Il cambio è immediato e non tocca i dati dei bambini.
- Su un nuovo dispositivo si riparte dal menu laterale.
