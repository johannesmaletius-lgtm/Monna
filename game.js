/* Monna – Spielzustand, Kartenstapel und Filter. Keine Darstellung, kein DOM.
 *
 * Es gibt bewusst keine Punkte und keine Gewinner. Antworten werden nie
 * gespeichert; localStorage kennt nur Einstellungen (Modus, Intensität und –
 * nur auf Wunsch – die beiden Namen).
 */
(function (global) {
  'use strict';

  const SPEICHER = 'monna.einstellungen';

  const DATEIEN = {
    wissen: 'data/wissen.json',
    persoenlich: 'data/persoenlich.json',
    aufgaben: 'data/aufgaben.json',
    minispiele: 'data/minispiele.json',
    stirnraten: 'data/stirnraten.json',
    werbinich: 'data/werbinich.json',
    hku: 'data/hku.json',
  };

  const MODI = [
    { id: 'couple', name: 'Couple', text: 'Für euch zwei als Paar.', bild: 'mode-couple', verfuegbar: true },
    { id: 'friends', name: 'Friends', text: 'Für zwei gute Freunde.', bild: 'mode-friends', verfuegbar: true },
    { id: 'party', name: 'Party', text: 'Für die große Runde, bis zu 6 Leute.', bild: 'mode-party', verfuegbar: true },
  ];

  const INTENSITAETEN = [
    { wert: 1, name: 'Leicht', text: 'Zum Ankommen: leichte, verspielte Karten.' },
    { wert: 2, name: 'Mittel', text: 'Dazu Karten, die etwas persönlicher werden.' },
    { wert: 3, name: 'Tief', text: 'Alle Karten, auch die, die nahegehen.' },
  ];

  /** Karten pro Runde in den Kartenkategorien. */
  const RUNDENLAENGE = 10;

  /** Spielerzahl im Party-Modus. */
  const MIN_SPIELER = 2;
  const MAX_SPIELER = 6;

  const zustand = {
    modus: null,          // 'couple' | 'friends' | 'party'
    namen: ['', ''],      // im Party-Modus 2–6 Einträge
    namenMerken: false,
    intensitaet: 2,       // 1–3, es gelten alle Karten bis zu dieser Stufe
    dran: 0,              // Index der Person, die gerade an der Reihe ist
    gegenueber: 1,        // Index der Person, die {andere} auf der aktuellen Karte ist
  };

  const daten = {};       // Inhalt der JSON-Dateien, nach Schlüssel aus DATEIEN
  const stapel = {};      // ein Stapel je Kartenquelle

  /* ---- Mischen und Ziehen ------------------------------------------------ */

  /** Fisher-Yates: gibt eine gemischte Kopie zurück. */
  function mischen(liste) {
    const kopie = liste.slice();
    for (let i = kopie.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [kopie[i], kopie[j]] = [kopie[j], kopie[i]];
    }
    return kopie;
  }

  /**
   * Kartenstapel ohne Wiederholung. Der Stapel merkt sich, was schon dran war,
   * auch wenn sich der Filter (Modus, Intensität) zwischendurch ändert. Erst
   * wenn alle passenden Karten gezogen wurden, wird neu gemischt.
   */
  class Stapel {
    constructor() {
      this.gesehen = new Set();
      this.folge = [];
      this.signatur = null;
      this.letzte = null;
    }

    /** @param karten bereits gefilterte Karten, jede mit eindeutiger `id` */
    ziehen(karten, signatur) {
      if (!karten.length) return null;
      if (signatur !== this.signatur || !this.folge.length) {
        this.signatur = signatur;
        let offen = karten.filter(k => !this.gesehen.has(k.id));
        if (!offen.length) {
          karten.forEach(k => this.gesehen.delete(k.id));
          offen = karten;
        }
        this.folge = mischen(offen);
        // Nach dem Neumischen nicht direkt mit der zuletzt gezeigten Karte beginnen.
        const oben = this.folge.length - 1;
        if (oben > 0 && this.folge[oben].id === this.letzte) {
          [this.folge[0], this.folge[oben]] = [this.folge[oben], this.folge[0]];
        }
      }
      const karte = this.folge.pop();
      this.gesehen.add(karte.id);
      this.letzte = karte.id;
      return karte;
    }

    /** Wie viele der übergebenen Karten wurden noch nicht gezeigt? */
    offen(karten) {
      return karten.filter(k => !this.gesehen.has(k.id)).length;
    }
  }

  /* ---- Filter ------------------------------------------------------------ */

  /** Im Party-Modus gelten alle Karten für Freunde, aber keine reinen Paar-Karten. */
  function passtModus(karte) {
    const m = karte.modus || 'beide';
    if (zustand.modus === 'party') return m === 'beide' || m === 'friends' || m === 'party';
    return m === 'beide' || m === zustand.modus;
  }

  function passt(karte) {
    return passtModus(karte) && (karte.intensitaet || 1) <= zustand.intensitaet;
  }

  function filtern(liste) {
    return (liste || []).filter(passt);
  }

  /** Kartenquellen der Runden. Jede liefert die aktuell passenden Karten. */
  const QUELLEN = {
    wissen: () => filtern(daten.wissen && daten.wissen.karten),
    fragen: () => filtern(daten.persoenlich && daten.persoenlich.karten),
    aufgaben: () => filtern(daten.aufgaben && daten.aufgaben.karten),
    satz: () => filtern(daten.minispiele && daten.minispiele.satzanfaenge),
  };

  function signatur() {
    return zustand.modus + '|' + zustand.intensitaet;
  }

  /** Zieht die nächste Karte einer Quelle (ohne Wiederholung). */
  function ziehen(quelle, karten) {
    const liste = karten || (QUELLEN[quelle] ? QUELLEN[quelle]() : []);
    if (!stapel[quelle]) stapel[quelle] = new Stapel();
    const karte = stapel[quelle].ziehen(liste, signatur());
    if (!karte) return null;
    const kopie = Object.assign({ typ: quelle }, karte);
    // Karten für zwei haben für größere Party-Runden einen eigenen Text.
    if (karte.party && party() && anzahl() > 2) kopie.text = karte.party;
    return kopie;
  }

  /** Anteil der Aufgaben in „Bunt gemischt“; der Rest sind persönliche Fragen. */
  const MIX_AUFGABEN = 0.3;

  /**
   * Wissensfragen sind die Ausnahme: Pro Runde kommt höchstens eine, als
   * Spezialkarte „Testen wir dein Allgemeinwissen“ – und auch nur mit dieser
   * Wahrscheinlichkeit. Nie als erste oder zweite Karte.
   */
  const WISSEN_CHANCE = { mix: 0.5, fragen: 0.3 };

  /** Reihenfolge der Kartenarten einer Runde. */
  function rundenFolge(typ, laenge) {
    let folge;
    if (typ === 'mix') {
      const aufgaben = QUELLEN.aufgaben().length ? Math.round(laenge * MIX_AUFGABEN) : 0;
      const fragen = QUELLEN.fragen().length ? laenge - aufgaben : 0;
      folge = mischen(Array(fragen).fill('fragen').concat(Array(aufgaben).fill('aufgaben')));
      while (folge.length < laenge) folge.push(aufgaben ? 'aufgaben' : 'fragen');
    } else {
      folge = Array(laenge).fill(typ);
    }
    // Im Party-Modus nur Fragen und Aufgaben, keine Wissenskarten.
    const chance = zustand.modus === 'party' ? 0 : (WISSEN_CHANCE[typ] || 0);
    if (laenge > 2 && QUELLEN.wissen().length && Math.random() < chance) {
      folge[2 + Math.floor(Math.random() * (laenge - 2))] = 'wissen';
    }
    return folge;
  }

  /** Die vier Antworten einer Wissenskarte in zufälliger Reihenfolge. */
  function antworten(karte) {
    return mischen([{ text: karte.richtig, richtig: true }]
      .concat(karte.falsch.map(text => ({ text, richtig: false }))));
  }

  /* ---- Spieler ----------------------------------------------------------- */

  function name(index) {
    const n = (zustand.namen[index] || '').trim();
    return n || 'Person ' + (index + 1);
  }
  const anzahl = () => zustand.modus === 'party' ? zustand.namen.length : 2;
  const party = () => zustand.modus === 'party';
  const dran = () => name(zustand.dran);
  const andere = () => name(zustand.gegenueber);
  /** Alle Namen, z. B. „Anna, Ben & Cleo“. */
  function alleNamen() {
    const liste = Array.from({ length: anzahl() }, (_, i) => name(i));
    return liste.length > 1 ? liste.slice(0, -1).join(', ') + ' & ' + liste[liste.length - 1] : liste.join('');
  }
  /** Im Party-Modus ist {andere} eine zufällige andere Person aus der Runde. */
  function gegenueberWaehlen() {
    const n = anzahl();
    if (n <= 2) { zustand.gegenueber = 1 - zustand.dran; return; }
    const r = Math.floor(Math.random() * (n - 1));
    zustand.gegenueber = r >= zustand.dran ? r + 1 : r;
  }
  function wechseln() {
    zustand.dran = (zustand.dran + 1) % anzahl();
    gegenueberWaehlen();
  }

  /** Ersetzt die Platzhalter {dran} und {andere} in Kartentexten durch die Namen. */
  function einsetzen(text) {
    return String(text).replace(/\{dran\}/g, dran()).replace(/\{andere\}/g, andere());
  }
  const bereit = () => MODI.some(m => m.id === zustand.modus && m.verfuegbar);

  /* ---- Einstellungen ----------------------------------------------------- */

  function speichern() {
    const e = { modus: zustand.modus, intensitaet: zustand.intensitaet, namenMerken: zustand.namenMerken };
    if (zustand.namenMerken) e.namen = zustand.namen;
    try { localStorage.setItem(SPEICHER, JSON.stringify(e)); } catch (_) { /* privater Modus: egal */ }
  }

  function namenAnpassen() {
    const n = party() ? Math.min(MAX_SPIELER, Math.max(MIN_SPIELER, zustand.namen.length)) : 2;
    const liste = zustand.namen.slice(0, n);
    while (liste.length < n) liste.push('');
    zustand.namen = liste;
  }

  function einstellungenLaden() {
    let e = null;
    try { e = JSON.parse(localStorage.getItem(SPEICHER) || 'null'); } catch (_) { e = null; }
    if (!e || typeof e !== 'object') return;
    if (MODI.some(m => m.id === e.modus && m.verfuegbar)) zustand.modus = e.modus;
    if ([1, 2, 3].includes(e.intensitaet)) zustand.intensitaet = e.intensitaet;
    zustand.namenMerken = e.namenMerken === true;
    if (zustand.namenMerken && Array.isArray(e.namen)) {
      zustand.namen = e.namen.slice(0, MAX_SPIELER).map(n => String(n || '').slice(0, 24));
    }
    namenAnpassen();
  }

  function setModus(id) { zustand.modus = id; namenAnpassen(); speichern(); }
  function setIntensitaet(wert) { zustand.intensitaet = wert; speichern(); }
  /** @param namen Liste der Namen (2 bzw. im Party-Modus 2–6) */
  function setNamen(namen, merken) {
    zustand.namen = namen.slice(0, MAX_SPIELER).map(n => String(n || '').trim().slice(0, 24));
    namenAnpassen();
    zustand.namenMerken = !!merken;
    zustand.dran = 0;
    gegenueberWaehlen();
    speichern();
  }

  /* ---- Daten laden ------------------------------------------------------- */

  let ladeVersprechen = null;
  function laden() {
    if (!ladeVersprechen) {
      ladeVersprechen = Promise.all(Object.entries(DATEIEN).map(([schluessel, pfad]) =>
        fetch(pfad)
          .then(antwort => {
            if (!antwort.ok) throw new Error(pfad + ': ' + antwort.status);
            return antwort.json();
          })
          .then(inhalt => { daten[schluessel] = inhalt; })
      )).catch(fehler => { ladeVersprechen = null; throw fehler; });
    }
    return ladeVersprechen;
  }

  global.Monna = global.Monna || {};
  global.Monna.Game = {
    MODI, INTENSITAETEN, RUNDENLAENGE, MIN_SPIELER, MAX_SPIELER, QUELLEN,
    zustand, daten,
    Stapel, mischen, ziehen, rundenFolge, antworten,
    passt, passtModus, filtern,
    name, dran, andere, wechseln, einsetzen, bereit, anzahl, party, alleNamen,
    setModus, setIntensitaet, setNamen, einstellungenLaden, speichern, laden,
  };
})(window);
