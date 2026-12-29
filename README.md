<img src="static/icons/icon-192.png" width="72" align="right" alt="">

# Darkroom for Immich

Eine Web-App, um Fotos aus [Immich](https://immich.app) zu entwickeln – RAW-Entwicklung und Bildbearbeitung im Browser.
Sie greift über die Immich-API auf deine Bibliothek zu. Das **Original bleibt immer unverändert**.
Getestet mit Immich 3.4 und 4.0 (Immich 4 ändert Fotos per `PATCH` statt `PUT` – Darkroom erkennt das selbst).

> Ein unabhängiges Projekt – **nicht** mit Immich oder FUTO verbunden und nicht von ihnen
> unterstützt.
> Freie Software unter der [GNU AGPL-3.0](#lizenz).

## Funktionen

- **RAW-Entwicklung** (LibRaw: CR2/CR3, NEF, ARW, RAF, ORF, RW2, DNG …) sowie JPEG, PNG, TIFF, HEIC/HEIF
- **Import** von der Speicherkarte, aus einem Ordner oder vom Handy direkt nach Immich – fortsetzbar, RAW+JPEG als Stapel, mit Album (siehe *Importieren*)
- **Live-Vorschau per WebGL2** mit derselben Mathematik wie der Export (getestet: Abweichung < 1/255)
- **Grundeinstellungen:** Profil für RAWs (*Kamera*: Look aus dem JPEG der Kamera, *Neutral*), Weißabgleich (Temperatur/Tönung, Pipette, Auto), Belichtung, Kontrast, Lichter, Tiefen, Weiß, Schwarz
- **Präsenz:** Struktur, Klarheit, Dunst entfernen, Dynamik, Sättigung
- **Gradationskurve** (RGB + einzelne Kanäle)
- **HSL / Farbe** (8 Farbbereiche: Farbton, Sättigung, Luminanz)
- **Color Grading** (Schatten / Mitteltöne / Lichter / Global, Überblendung, Abgleich)
- **Details:** Schärfen (Betrag, Radius, Maskieren), Rauschreduzierung Luminanz/Farbe, exakt in der 1:1-Ansicht (vom Server in voller Auflösung berechnet);
  die Vorschau zeigt das Schärfen angenähert (3×3-Filter in Vorschaugröße, so scharf wie das verkleinerte Export-Bild)
- **Effekte:** Vignette, Körnung
- **Objektivkorrekturen:** Profile aus der lensfun-Datenbank (Verzeichnung, chromatische Aberration,
  Vignettierung; Objektiv wird aus den EXIF-Daten erkannt oder von Hand gewählt) und manuelle
  Korrektur (Verzeichnung, Vignettierung, Farbsäume)
- **Transformieren:** Vertikal, Horizontal, Drehen, Seitenverhältnis, Skalieren, Versatz und
  **Upright** (Ausgleichen, Vertikal, Auto, Voll) – erkennt Linien im Bild und richtet stürzende Linien auf
- **Masken:** bis zu 8 lokale Korrekturen – linearer Verlauf, radialer Verlauf, Pinsel (Malen/Radieren,
  Größe, weiche Kante, Fluss), umkehren, Luminanzbereich, 12 Regler je Maske (Belichtung bis Tönung)
- **Reparieren:** standardmäßig KI-Entfernen; außerdem Heilen oder Stempeln (bis zu 32 Stellen, Quelle wird
  automatisch gesucht und lässt sich verschieben)
- **Bewerten:** Sterne 1–5, Favorit (♥), Ablehnen (✕) – in Immich gespeichert, auch für die Versionen
- **Clipping-Warnung:** ausgefressene Lichter (alle Farbkanäle weiß) rot, nur einzelne Farbkanäle am Anschlag (kräftige Farben verlieren Abstufung) orange, abgesoffene Tiefen blau im Foto; das Dreieck im Histogramm leuchtet entsprechend rot oder orange – Taste `J`, die Dreiecke
  im Histogramm oder „◭ Clipping“ im Abschnitt Tonwert (auch auf dem Handy, wo es kein Histogramm gibt)
- **Vergleichen:** 2–4 Fotos nebeneinander, Zoom und Verschieben gekoppelt, bewerten per Taste
- **Stichwörter & Beschreibung** (Immich-Tags, mit Hierarchie „Urlaub/Italien“) für einzelne Fotos
  oder die ganze Auswahl, Filter nach Stichwort
- **Drucken:** einzelne Fotos oder eine Auswahl, mit Vorschau – Papier von 10 × 15 bis A3, mehrere Fotos
  pro Seite, feste Größen (9 × 13, 10 × 15, Passbild …), auch vom Handy; oder als PDF
- **⤓ Herunterladen** im Viewer: das gezeigte Foto oder die gezeigte Version direkt als Datei
- **Exportieren / Herunterladen:** JPEG oder TIFF 16 Bit oder das Original, lange Kante, Qualität,
  Wasserzeichen, Standort entfernen; mehrere Fotos als ZIP. Metadaten (EXIF, GPS, Stichwörter,
  Beschreibung, Bewertung) kommen mit.
- **Zusammenfügen:** HDR aus Belichtungsreihen und Panoramen – als neues lineares DNG in Immich
- **KI-Entrauschen:** neuronales Netz (SCUNet) auf der NVIDIA-Grafikkarte oder dem Prozessor,
  Ergebnis als „…-Enhanced-NR.dng“
- **Objektivunschärfe (Bokeh):** Hintergrund (und Vordergrund) nachträglich unscharf wie mit
  offener Blende – Tiefe per KI aus dem Foto geschätzt, Fokuspunkt per Klick, live in der Vorschau
- **KI-Retusche:** störende Objekte wegmalen (*Reparieren → Entfernen (KI)*, LaMa) und KI-Masken
  **Himmel** und **Motiv** für lokale Anpassungen
- **Zuschneiden & Ausrichten:** Seitenverhältnis standardmäßig *Original* (ist das Foto schon auf ein anderes zugeschnitten, steht dieses bzw. *Frei* da), frei oder fest; auf Touch-Geräten ist der Rahmen immer so groß wie möglich und das Foto bewegt sich darunter: zwei Finger auseinander zoomen hinein, zusammen heraus (höchstens das ganze Foto), zwei Finger oder ein Finger im Rahmen verschieben das Foto; nach dem Ziehen an Ecken/Kanten wächst der Rahmen wieder auf volle Größe und das Foto zoomt mit; Gerade-Ausrichten mit automatischer Begrenzung, 90°-Drehen, Spiegeln
- Vorher/Nachher, Verlauf mit Rückgängig/Wiederholen, Vorgaben (eigene speichern), Einstellungen kopieren/einfügen, Histogramm mit Clipping-Anzeige
- Automatische Entwürfe: Ungespeicherte Änderungen bleiben pro Foto erhalten, auch nach einem
  Neustart, und werden beim nächsten Öffnen wiederhergestellt. „Speichern“ speichert immer nur das
  gerade geöffnete Foto. Fotos mit Entwurf sind in der Übersicht mit „✎ Entwurf“ markiert.
- **Auto-Tonwert** misst das Bild (Helligkeit, Lichter-/Tiefen-Clipping, Kontrastumfang, Dunst,
  Farbigkeit) an einer kleinen Vorschau und stellt die Regler gezielt ein. Nacht- und
  Low-Key-Aufnahmen werden erkannt und bleiben dunkel, statt flau aufgehellt zu werden.
  Aufgehellt wird nur so weit, wie es die hellen Stellen zulassen: Gesichter, Haut und
  angestrahlte Flächen fressen nicht aus. JPEG/HEIC hat die Kamera schon belichtet – die
  Automatik ändert sie deshalb nur einen Teil des Wegs, RAW den ganzen.
  Ein zweiter Klick auf „Auto“ nimmt die Automatik wieder zurück; solange das
  Auto-Ergebnis aktiv ist, ist der Knopf hervorgehoben.
- **Mehr als Tonwerte:** Die Automatik gleicht außerdem den **Weißabgleich** aus (starke
  Stimmungen wie Sonnenuntergang oder Kerzenlicht werden nur abgeschwächt), stellt **Schärfen und
  Rauschreduzierung nach dem ISO-Wert** der Aufnahme ein (RAW kräftiger als die schon bearbeiteten
  JPEG/HEIC; bei hohem ISO mehr Rauschreduzierung und Schärfen nur an Kanten; ein KI-entrauschtes DNG wird nur noch geschärft) und kann auf Wunsch
  den **Himmel zurückholen**: Die KI erkennt den Himmel und legt eine Maske „Himmel (Auto)“ an, die
  einen hellen Himmel abdunkelt und ihm Farbe zurückgibt – wie stark, hängt davon ab, wie viel
  heller der Himmel als der Rest ist. Ebenso mit der Motiv-KI: **Motiv aufhellen** (Person /
  Hauptmotiv etwas heller, bei Gegenlicht mehr, etwas mehr Plastizität, Haut nur leicht geglättet;
  die Hautfarbe wird gemessen: zu rote Haut geht Richtung Grün und etwas kühler, zu kräftige
  bekommt weniger Sättigung, natürliche bleibt, wie sie ist) und **Hintergrund abdunkeln**
  (umgekehrte Motivmaske: alles drumherum dunkler und ruhiger). Beide messen am fertigen Bild,
  wie hell Motiv und Hintergrund wirklich sind: Der Hintergrund wird mindestens so weit
  abgedunkelt, dass er klar dunkler als das Motiv ist, das Motiv nur so weit aufgehellt, dass
  es nicht ausfrisst. **Hintergrund unscharf** berechnet mit der KI die Tiefe und setzt die
  Objektivunschärfe: scharf bleibt das Motiv (bei einer Person der Kopf, Fokusbereich so weit,
  dass Haare und Schultern mitkommen), ohne erkanntes Motiv die Bildmitte. Die Masken („Himmel (Auto)“,
  „Motiv (Auto)“, „Hintergrund (Auto)“) lassen sich danach wie jede andere bearbeiten.
- **KI-Automatik:** ein Auto-Profil, das erst erkennt, was das Foto zeigt, und die Automatik dann
  darauf einstellt. Erkannt werden Porträt, Personengruppe, Landschaft, Sonnenuntergang, Nacht,
  Stadt & Architektur, Innenraum, Essen, Tier, Nahaufnahme, Schnee, Strand & Meer, Nebel, Bühne &
  Konzert und Dokument; was erkannt wurde, steht in der Meldung und im Verlauf („Auto (KI: Landschaft ·
  Sonnenuntergang)“). Je Szene werden die Profilwerte verschoben – gewichtet danach, wie sicher die
  Erkennung ist, Mischungen werden gemischt. Beispiele: Landschaft mehr Dunst entfernen, Dynamik und
  Himmel-Maske, keine Motiv-Maske; Porträt weicher, Motiv heller, etwas wärmer, weniger Schärfen;
  Sonnenuntergang behält die warme Stimmung (kaum Weißabgleich, keine kühlende Himmel-Maske); Nacht
  und Bühne bleiben dunkel; Nebel bleibt neblig; Schnee wird heller. Alles landet in normalen Reglern
  und Masken.
  Woher: **Immichs Dienst für maschinelles Lernen** (das CLIP-Modell der Smart Search) vergleicht die
  Vorschau mit kurzen Beschreibungen der Szenen – mit dem Modell, das Immich eingestellt hat (gelesen
  aus den Immich-Einstellungen, wenn der API-Schlüssel das darf, sonst `IMMICH_ML_MODEL`, sonst
  `ViT-B-32__openai`); es wird nichts heruntergeladen. Die Adresse steht unter Einstellungen →
  „KI-Automatik (Immich-KI)“ (mit „Testen“) oder in `IMMICH_ML_URL`. Dazu kommen die **Gesichter**, die
  Immich gefunden hat (Anzahl und Größe: großes Gesicht = Porträt, mehrere = Gruppe), und die EXIF-Daten.
  Ohne erreichbaren Dienst arbeitet das Profil nur mit Gesichtern und Belichtung (Nacht), sonst wie
  *Standard*. Die Erkennung wird je Foto gespeichert (`DATA_DIR/scenes/`), Gesichter werden jedes
  Mal frisch gefragt (Immich findet sie evtl. erst später). Für die Gesichter braucht der API-Schlüssel
  `face.read`. Ist die KI-Automatik das gewählte Profil, wird die Erkennung schon beim Öffnen eines
  Fotos (und für das nächste) angestoßen – ein Tippen auf Auto ist dann meist sofort fertig. Solange
  Erkennung oder KI-Masken noch laufen, pulsiert der Auto-Button blau.

  Damit Darkroom den Dienst erreicht: Bei getrennten Containern im selben Docker-Netzwerk
  `http://immich_machine_learning:3003`, sonst die IP mit Port 3003 (nicht in jedem Aufbau freigegeben).
  Beim Komplett-Image von imagegenius (Immich und ML in einem Container) lauscht ML nur intern – dort
  die Variable `MACHINE_LEARNING_HOST=0.0.0.0` setzen und die IP des Immich-Containers nehmen. Der
  Dienst hat keine Anmeldung: wer ihn erreicht, kann ihn rechnen lassen (aber keine Fotos abrufen).
- **Einstellungen** (⚙) in Gruppen, die sich einzeln auf- und zuklappen lassen: *Bibliothek &
  Anzeige*, *Bearbeiten*, *Effekte*, *Speichern*, *KI*, *Server*, *Über*; welche offen sind, merkt sich das Gerät.
- **Filmstreifen:** Unten im Viewer und im Editor klappt ein Streifen mit den Fotos davor und
  danach auf (Leiste „Filmstreifen“ oder Taste `F`); ein Klick öffnet das Foto, das aktuelle ist
  markiert und steht in der Mitte. Der Streifen liegt unter dem Foto, nicht darüber: das Foto wird
  über ihm eingepasst. Am Ende der geladenen Liste wird weitergeladen. Ob er offen ist, merkt sich
  das Gerät.
- **Auto verbessern (Rechner):** rechts unter dem Histogramm ein großer Button mit dem aktiven
  Profil daneben (Klick darauf: Profil wählen). Darunter steht, was die *KI-Automatik* erkannt
  hat („Erkannt: Landschaft · Porträt“) – solange dieses Ergebnis gilt; auf dem Handy als kleiner
  Hinweis oben links auf dem Foto. Solange die Automatik arbeitet (Motiv erkennen, KI-Masken),
  läuft über dem Foto ein Effekt (Standard: Schimmer; siehe Effekte).
- **Effekte** (⚙ Einstellungen → Effekte): *Während die KI arbeitet* – Schimmer (Standard; ein
  heller Glanz zieht über das Foto), Scan (eine Lichtkante läuft darüber), Raster (ein Messgitter wird abgetastet), Welle (Ringe von
  der Mitte aus) oder Aus. *Konturen zeigen*: wenn die KI Himmel, Motiv oder Hintergrund gefunden
  hat, läuft kurz ein Leuchtrand um die Fläche. *Fokus-Puls*: bei der Unschärfe pulsiert ein Ring
  dort, wo scharf gestellt wird. *Ergebnis überblenden*: Auto und KI-Masken gleiten in gut einer
  halben Sekunde in das neue Ergebnis statt zu springen (nicht beim Verarbeiten mehrerer Fotos und
  nicht bei „Bewegung reduzieren“ im System).
- **Dateityp auf den Kacheln:** *RAW* für Kamera-RAWs, *DNG* für DNG-Dateien, *✦ Entrauscht* für
  KI-entrauschte DNGs („…-Enhanced-NR.dng“), *HDR* und *Pano* für zusammengefügte (in der Liste kurz *✦ NR*).
- **Auto-Profile:** Über „▾“ neben „Auto“ (auf dem Handy: „Auto“ ganz links in der unteren Leiste – farbig hervorgehoben –, der kleine Pfeil daneben oder „Auto“ lange drücken) wählst du,
  wie die Automatik arbeitet: *Standard*, *KI-Automatik* (siehe unten), *KI-Automatik + Unschärfe* (dasselbe, und bei Personen, Tieren, Nahaufnahmen und Essen wird der Hintergrund unscharf – bei Landschaft, Stadt usw. nicht), *KI-Automatik + Entrauschen* (dasselbe, und verrauschte Fotos werden vorher KI-entrauscht, siehe unten), *Natürlich*, *Kräftig*, *Himmel zurückholen*, *Hell & luftig*,
  *Dunkel & stimmungsvoll*, *Warm*, *Kühl*, *Pop*, *Portrait Studio* (KI: Motiv),
  *Portrait dunkler Hintergrund* (KI: Motiv und Hintergrund), beide auch als *Bokeh*-Version
  (zusätzlich Hintergrund unscharf, Unschärfe 25), *Schwarz-Weiß* oder eigene Profile
  mit selbst gewähltem Namen. Auch die mitgelieferten Profile lassen sich mit ✎ bearbeiten und
  umbenennen; ↺ setzt sie auf die mitgelieferte Fassung zurück. Mit welchem Profil „Auto“ jedes
  Mal startet, wenn du den Editor öffnest, steht unter Einstellungen → Auto verbessern → „Auto-Profil
  beim Öffnen“ (Standard: *KI-Automatik*; „Zuletzt gewähltes behalten“ merkt sich die letzte Wahl).
  Darunter „Für mehrere Fotos“: das Profil, das bei „Auto verbessern…“ für eine Auswahl vorgewählt ist.
  Dort steht auch die **Profilverwaltung**: Profile sortieren (am Griff ⠿ ziehen), bearbeiten, umbenennen, klonen, ausblenden (fehlen
  dann in den Auswahllisten), neu anlegen und eigene löschen – auch über „Profile verwalten …“ im Profilmenü.
  Unter Bearbeiten, für das Handy: „Regler beim Öffnen“ – aufgeklappt (Licht), zugeklappt (nur das Foto)
  oder wie zuletzt. Ein Profil legt fest:
  Helligkeit (Verschiebung der Zielhelligkeit in EV), Kontrast (wird zum gefundenen Wert addiert),
  Brillanz (0–100: Lichter/Tiefen als Grundwert),
  die Stärke von Lichter retten, Tiefen aufhellen, Weißpunkt, Schwarzpunkt, Dunst entfernen und
  Dynamik (0–200 %, 0 = Regler bleibt unberührt), ob Nacht-/Low-Key-Fotos erkannt werden, und
  unter „Farbe“: Sättigung (−100 = Schwarzweiß … +50), Weißabgleich (0–100 %) und Wärme
  (−40 kühler … +40 wärmer), unter „Details“: Schärfen und Rauschreduzierung (je 0–200 %; die
  Rauschreduzierung entfällt bei KI-entrauschten Fotos), unter „KI-Masken“:
  Himmel zurückholen, Motiv aufhellen und Hintergrund abdunkeln (je 0–200 %) und Hintergrund
  unscharf (0–100, der Wert der Objektivunschärfe); 0 = keine KI. Unter „KI-Entrauschen vorher“:
  *Nie*, *Wenn Rauschen erkannt wird* (schon bei leichtem / bei deutlichem / nur bei starkem Rauschen)
  oder *Ab einem ISO-Wert* (800 … 25600), dazu die Stärke.
- **KI-Entrauschen im Auto-Profil:** Ein Profil mit „KI-Entrauschen vorher“ (mitgeliefert:
  *KI-Automatik + Entrauschen*, ab deutlichem Rauschen) entrauscht ein Foto zuerst wie
  „KI-Entrauschen…“ – nur RAW-Dateien (JPEGs hat Kamera oder Handy schon entrauscht; für sie bleibt
  „KI-Entrauschen…“ von Hand) –, es entsteht ein neues DNG „…-Enhanced-NR.dng“ oben im Stapel, das Original
  bleibt – und wendet die Automatik dann auf das neue DNG an. Das **Rauschen wird gemessen**:
  in der Vorschau in den ruhigsten Flächen (Struktur zählt so kaum mit), so wie es *nach* dem
  Aufhellen durch die Automatik zu sehen ist – ein unterbelichtetes Foto mit ISO 800, das um zwei
  Blenden aufgehellt wird, rauscht dann so wie eines mit ISO 3200. Zur Einordnung (APS-C-Canon,
  richtig belichtet): ISO 400 ≈ 0,7, ISO 1600 ≈ 1,2, ISO 3200 ≈ 1,7, ISO 6400 ≈ 2,4; „leicht“ ab 1,1,
  „deutlich“ ab 1,5, „stark“ ab 2,2. Alternativ zählt nur der ISO-Wert aus den EXIF-Daten.
  Bei **Auto verbessern** für mehrere Fotos geschieht das von selbst (auf dem Server, ein Foto nach
  dem anderen entrauscht; ist schon ein entrauschtes DNG im Stapel, wird es wiederverwendet). Im
  **Editor** rechnet „Auto“ wie gewohnt sofort; würde das Profil das Foto entrauschen, geht es auf der
  entrauschten Fassung weiter: Gibt es sie schon, wechselt der Editor dorthin und wendet die Automatik an.
  Sonst bietet ein Hinweis „Entrauschen + Auto“ an (läuft auf dem Server im Hintergrund), und die neue
  Fassung öffnet sich, sobald sie fertig ist. Das Original bleibt, wie es vor der Automatik war.
  *Standard* ist an einem von Hand entwickelten Foto abgestimmt: **Brillanz** 50 (Lichter etwa −68,
  Tiefen +48 als Grundwert, Weiß- und Schwarzpunkt holen den vollen Umfang zurück – mehr Zeichnung und
  Leuchten), Dynamik mindestens +20, Sättigung +5, dazu die KI-Masken Himmel (klar: Dunst entfernen,
  Klarheit, etwas kühler; ein sehr heller Himmel wird abgedunkelt), Motiv (etwas heller und wärmer) und
  Hintergrund (etwa −0,6 EV, ruhiger; bei Gegenlicht deutlich weniger). Die übrigen Profile bauen
  darauf auf: *Natürlich* mit wenig Brillanz und ohne KI, *Kräftig*/*Pop* mit mehr, die Portraits weicher.
  Ohne KI-Modelle arbeitet „Auto“ wie gewohnt ohne Masken.
  Beim Anlegen und Bearbeiten siehst du die Wirkung sofort am offenen Foto; „Abbrechen“ stellt
  die Regler wieder her. Das gewählte Profil gilt auch für „Auto“ im Handy-Menü und für
  HDR/Panorama und wird auf dem Server gespeichert (`/data/auto-presets.json`), also auf allen Geräten.
- **Schnelles Durchblättern:** Das nächste Foto (in Blätterrichtung) wird schon im Hintergrund
  vorgeladen. Am Rechner lädt der Browser die Vorschau komplett vor, am Handy bereitet nur der
  Server sie vor (spart mobile Daten). Einstellbar unter ⚙ Einstellungen.

## Ansehen, dann bearbeiten

- **Ansicht:** Ein Foto in der Bibliothek öffnet sich erst zum Ansehen – groß, ohne Regler, wie in
  Immich. Mausrad, Doppelklick oder Doppeltippen/Zweifinger-Zoom vergrößern (dafür wird die volle
  Auflösung nachgeladen), `←`/`→` oder Wischen blättern, `1`–`5`/`P`/`X` bewerten. Gespeicherte
  Bearbeitungen sind markiert.
- **✎ Bearbeiten** (oder `E`) öffnet den Editor. Wer ein Foto einen Moment ansieht, bekommt es im
  Hintergrund schon fürs Bearbeiten vorbereitet. „‹“ führt vom Editor zurück in die Ansicht (mit
  dem gespeicherten Ergebnis), von dort in die Bibliothek – das Foto bleibt dort markiert.
- Wer lieber direkt bearbeitet: ⚙ Einstellungen → Bearbeiten → „Foto antippen öffnet: Editor“.
- **Foto-Infos** (ⓘ oder `I`) gibt es in der Ansicht und im Editor; **EXIF** (oder `Umschalt+I`)
  zeigt alle Metadaten der Originaldatei (über exiftool, nach Gruppen wie IFD0, ExifIFD,
  Herstellerdaten, XMP, GPS), mit Suche. Im Editor stehen die wichtigsten Daten links unter
  „Metadaten (EXIF)“.
- **Leisten ausblenden:** Im Editor blendet `Tab` (oder das Symbol oben) die Seitenleisten aus, das
  Foto bekommt die ganze Fläche. Auf dem Handy klappt der Pfeil unten rechts im Bild die ganze
  Bearbeitungsleiste weg und wieder ein.

## Videos und Live-Fotos

- **In der Bibliothek** stehen Videos (Kachel mit ▶ und Länge) und Live-Fotos (Kachel mit „LIVE“)
  zwischen den Fotos. Der Filter „Medientyp“ zeigt nur Fotos oder nur Videos. Der Bewegungsteil
  eines Live-Fotos ist in Immich versteckt und erscheint nicht als eigene Kachel.
- **Videos** laufen in der Ansicht direkt los, mit Leiste für Abspielen/Pause, Zeit und Ton (Ton
  aus bleibt gemerkt). Tippen ins Bild oder `Leertaste` pausiert, Wischen blättert weiter. Das Video
  wird über Darkroom von Immich gestreamt; Spulen geht sofort.
- **Live-Fotos** zeigen das Standbild. „LIVE“ oben links spielt die Bewegung einmal ab; auf dem
  Handy und Tablet spielt sie, solange man den Finger auf dem Foto hält. Bearbeiten öffnet bei einem
  Live-Foto den normalen Foto-Editor (gespeichert wird das Standbild, ohne Bewegung).
- **Fotofunktionen** wie Vergleichen, Einstellungen übertragen, Zusammenfügen oder Entrauschen
  überspringen Videos in der Auswahl.

### Videos bearbeiten

„✎ Bearbeiten“ bei einem Video öffnet einen einfachen Video-Editor:

- **Kürzen:** Griffe an der Zeitleiste ziehen oder Start/Ende eintippen, „Start hier“ und „Ende hier“
  nehmen die aktuelle Stelle (`I` / `O`). Die Vorschau läuft in einer Schleife im geschnittenen
  Bereich.
- **Drehen und Spiegeln** in 90°-Schritten, **Zuschnitt** auf ein Seitenverhältnis (mittig: 16:9,
  9:16, 1:1, 4:5, 5:4, 4:3, 3:4), **Tempo** 0,5× bis 2× (der Ton wird mitgezogen, ohne
  Tonhöhenänderung), **Ton entfernen**.
- **Farbe:** Belichtung, Kontrast, Sättigung, Temperatur. Die Vorschau zeigt genau die Rechnung, die
  beim Speichern angewendet wird.
- **Speichern** rechnet das Video mit ffmpeg auf dem Server neu (H.264, MP4) und lädt es als neue
  Version hoch. Wie bei Fotos landet sie im Stapel über dem Original (abschaltbar), das Original
  bleibt unverändert, Aufnahmedatum und Ort werden übernommen. Eine gespeicherte Version öffnet
  wieder den Editor des Originals mit ihren Einstellungen; „Neue Version vom Original“ fängt neu an.
- **Nur gekürzt** (ohne Drehen, Farbe usw.) geht ohne Neuberechnung in Sekunden, beginnt dann aber
  am Schlüsselbild vor dem Startpunkt (oft bis zu 2 s früher). „Bildgenau schneiden“ rechnet neu.
- Neu berechnete Videos sind SDR mit 8 Bit: HDR-Videos (z. B. vom iPhone) verlieren dabei ihren
  HDR-Look. Das Neuberechnen dauert je nach Server etwa so lange wie das Video oder länger; der
  Fortschritt steht unten, man kann währenddessen weiterarbeiten.

## Zeitachse und Rückblick

- **Ansicht** – umschaltbar mit den drei Knöpfen in der Leiste über den Fotos (oder ⚙ Einstellungen → Bibliothek & Anzeige):
  Die Leiste (mit Filtern und Auswahlleiste) bleibt beim Scrollen oben stehen.
  - *Zeitachse* (Standard) wie in Immich – nach Monat und Tag gruppiert, die Fotos in ihrem
    Seitenverhältnis in Zeilen. Der Kreis neben einem Tag wählt alle Fotos dieses Tages aus
    (z. B. für HDR, Bewerten, Export).
  - *Raster* – alle Fotos ohne Tagesgruppen.
  - *Liste* (nur am Computer) – eine Zeile je Foto: Miniatur, Dateiname (mit RAW/Stapel/Entwurf/XMP),
    Aufnahmedatum, Typ, Dateigröße, Pixel, Megapixel, Kamera, Objektiv, Aufnahmedaten (Blende, Zeit, ISO,
    Brennweite), Bewertung/Favorit und Ort. Maus über die Miniatur zeigt das Foto groß. Ein Klick
    auf eine Spaltenüberschrift sortiert danach, ein zweiter dreht die Richtung (▲/▼; wird gemerkt).
    Nach Datum sortiert Immich, Seite für Seite. Für jede andere Spalte lädt Darkroom erst alle
    Fotos der Ansicht (mit Fortschritt, in großen Seiten; bis 20 000 – für mehr vorher filtern) und
    sortiert dann. Dauert das zu lange, springt *Abbrechen (nach Datum sortieren)* zurück zur schnellen
    Datumssortierung. Sind schon alle geladen, sortiert ein Klick sofort ohne neue Anfrage. Gezeichnet
    werden die Zeilen in Blöcken von 300 – die nächsten erscheinen beim Scrollen.
    Öffnen, Auswählen (auch mit Strg/Umschalt) und Blättern im Viewer folgen der Reihenfolge der Liste.

  Der Haken *Fotos im echten Seitenverhältnis* (Standard: an) gilt für beide Ansichten: an zeigt
  die Fotos unbeschnitten in Zeilen, aus gleich große, quadratische Kacheln. Umschalten geht auch
  direkt mit dem Knopf neben den Ansichtsknöpfen (▭ Originalformat / ▢ quadratisch).

  Suchergebnisse sind nach Relevanz sortiert und erscheinen deshalb ohne Tagesgruppen.
- **Zeitstrahl** (rechts in der Zeitachse, wie in Immich): die Jahre von oben (neu) nach unten (alt),
  jeder Monat so hoch, wie er Fotos hat (Zahlen aus Immichs Zeitachse; ein Stapel zählt einmal).
  In Ruhe ist nur ein schmaler Griff zu sehen, der beim Monat oben in der Ansicht steht; die Fotos
  laufen bis zum Rand darunter durch, und neben dem Griff gehen Tipps und Wischen an die Fotos. Erst beim
  Berühren, Darüberfahren oder Ziehen klappt die Skala mit den Jahren auf; beim Ziehen läuft links
  am Griff ein Schild mit dem gewählten Monat mit (mit dem Finger etwas weiter links, damit er es
  nicht verdeckt). Loslassen oder ein Klick springt hin: ist der
  Monat schon geladen, wird dorthin gescrollt, sonst lädt Darkroom ab diesem Monat (älter geht's
  beim Scrollen weiter, *↑ Neueste Fotos* oder ganz oben auf dem Zeitstrahl führt zurück). Tastatur: ↑/↓ ein Monat, Bild ↑/↓ ein Jahr. Mit Filtern, die
  Immich nicht zählen kann (z. B. nur RAW), ist die Verteilung ungefähr; ein Zeitraum-Filter kürzt
  ihn. Bei Suche, Raster- und Listenansicht und in den Entwürfen gibt es ihn nicht.
- **Größe der Miniaturansichten:** Regler ▦ in der Leiste über den Fotos und über den Alben
  (getrennt einstellbar, wird pro Gerät gemerkt); auf Touch-Geräten geht es auch mit zwei
  Fingern (auseinanderziehen = größer). Große Kacheln laden Immichs Vorschau statt des kleinen
  Vorschaubilds, damit sie scharf bleiben.
- **Alben** als eigener Bereich (oben „Alben“, auf dem Handy unten): Kacheln mit Titelbild,
  Anzahl und Suche; ein Tipp öffnet das Album in der Bibliothek. Ein offenes Album hat eine
  eigene Adresse (`#/album/…`): Zurück (Android-Geste, Browser) führt dorthin, woher es geöffnet
  wurde – in die Alben-Übersicht oder zu „Alle Fotos“. Aus einem Foto des Albums geht es zurück
  ins Album.
- **Auf dem Handy** liegt die Navigation unten wie in der Immich-App: *Fotos · Alben ·
  Werkzeuge*. Sie bleibt auch beim Ansehen eines Fotos sichtbar („Fotos“ führt zurück zur Übersicht)
  und wird nur beim Entwickeln ausgeblendet; „Fotos“ nochmals antippen springt nach oben.
- **Rückblick „Vor … Jahren“:** oben in „Alle Fotos“ eine Karte pro Jahr mit Fotos von genau
  diesem Kalendertag (Ortszeit der Aufnahme). Ein Klick zeigt die Fotos jenes Tages mit allen
  Werkzeugen, „← Zurück“ oder die Zurück-Geste führt zurück zu allen Fotos. Mit ▾ einklappbar (bleibt gemerkt), in den
  Einstellungen abschaltbar.

- **Alben als Liste:** Knopf rechts über den Alben (auch am Handy; je Gerät gemerkt): Titelbild, Name,
  Anzahl, Zeitraum und letzte Änderung, nach jeder Spalte sortierbar. Mit den Haken (Umschalt-Klick für
  einen Bereich, der Haken im Kopf für alle angezeigten) wählst du ein oder mehrere Alben:
  - **Umbenennen…** (ein Album; am Computer auch ✎ in der Zeile).
  - **Zusammenführen…** (ab zwei): Zielalbum wählen – vorgeschlagen ist das größte – und auf Wunsch gleich
    einen neuen Namen vergeben. Alle Fotos kommen ins Ziel, auch archivierte und die im Papierkorb. Ein Album
    wird erst gelöscht, wenn geprüft ist, dass jedes seiner Fotos im Ziel liegt; sonst bleibt es bestehen.
  - **Löschen…** löscht nur das Album, **nie Fotos** – sie bleiben in der Bibliothek. Beschreibung,
    Freigaben und Kommentare des Albums gehen dabei verloren (ebenso bei den zusammengeführten Alben).

- **Über den Fotos** stehen am Computer das Suchfeld (Dateiname oder Smart Search) und die Umschalter
  **★ Favoriten** und **✎ Entwürfe**; ein zweiter Klick zeigt wieder alle Fotos. In einem Album steht dort sein
  Name, das × schließt es. Zu den Alben geht es über den Alben-Tab oder den Albenbereich rechts.
- **Alben filtern** (Knopf **Filter**, für Kacheln, Liste und den Albenbereich neben den Fotos): Anzahl der Fotos von/bis, Zeitraum der Fotos
  (Jahr oder ab/bis; es zählen Alben, deren Zeitraum sich damit überschneidet), letzte Änderung, Teilen
  (geteilt, nicht geteilt, von mir, mit mir, mit öffentlichem Link), Person, *Doppelte Namen* (praktisch vor
  dem Zusammenführen), *Leere Alben* und *Fotos von einem Tag*. Neben „Alben“ steht dann z. B. „12 von 80“; nach dem
  Neuladen der Seite ist der Filter wieder aus.
- **Fotos in Alben ziehen** (Computer): Der Knopf mit der geteilten Fläche über den Fotos öffnet rechts einen
  Albenbereich (Breite an der Trennlinie ziehbar; dieselbe Ansicht wie im Alben-Tab,
  mit Kacheln, Liste, Filter, Sortieren, Mehrfachauswahl, Umbenennen, Teilen, Zusammenführen und Löschen). Ein Foto mit der Maus auf ein Album ziehen ordnet es
  zu; ist es markiert, kommen alle markierten mit. Ziele sind auch **+ Neues Album** oben im Bereich.
  Statt zu ziehen geht auch das **+** auf einem Album, wenn Fotos markiert sind. *Rückgängig* in der Meldung nimmt
  genau die eben hinzugefügten Fotos wieder heraus, Esc bricht das Ziehen ab. Mit **Nur Fotos ohne Album**
  verschwinden einsortierte Fotos sofort aus der Übersicht. Die Fotos werden zugeordnet, nicht verschoben:
  Aus anderen Alben werden sie nicht entfernt.
- **Alben teilen** mit anderen Benutzern deines Immich: in der Liste **Teilen…** (auch für mehrere Alben auf
  einmal) oder im geöffneten Album. Personen anhaken und wählen, ob sie *nur ansehen* oder *bearbeiten*
  dürfen (Fotos hinzufügen und entfernen). Geteilte Alben tragen das Abzeichen **Geteilt** – auf der Kachel und in der
  Liste. Über den Fotos eines geöffneten Albums steht, mit wem es geteilt
  ist; aufgeklappt lassen sich Rechte ändern, Personen entfernen und hinzufügen (oder ein fremdes Album
  verlassen). Öffentliche Links zeigt Darkroom an, verwaltet werden sie in Immich. Nötige Rechte des
  API-Schlüssels: `albumUser.create`, `albumUser.update`, `albumUser.delete`.

  Alben, die jemand mit dir geteilt hat, kannst du nicht löschen und nur als Ziel wählen. Der
  API-Schlüssel braucht dafür `album.update` und `album.delete`.

## Filter und Alben

- **Filter** (Bibliothek, Knopf „Filter“): Standort (mit/ohne), Dateityp (RAW/kein RAW),
  mit Darkroom bearbeitet / noch nicht bearbeitet, Bewertung (ab ★ … ★★★★★, unbewertet),
  Kamera-Hersteller, Kamera-Modell, Objektiv, Land (Auswahllisten kommen aus Immich),
  Aufnahmezeitraum, Dateigröße (ab / bis in MB), „In keinem Album“. Filter lassen sich mit Suche, Favoriten und Alben
  kombinieren; aktive Filter stehen oben mit „zurücksetzen“.
  **Stapel zählen als Ganzes:** Passt irgendein Foto eines Stapels (z. B. das RAW unter einer
  gespeicherten JPEG-Version beim Filter „RAW“, ein Favorit im Stapel, der Dateiname des Originals
  bei der Suche), erscheint der Stapel – wie sonst als sein oberstes Foto mit Stapel-Abzeichen, einmal.
- **Zu Album hinzufügen:** Fotos auswählen → „Zu Album…“ → Album wählen oder neuen Namen
  eingeben (legt das Album an).
- **Aus Album entfernen:** In einem geöffneten Album Fotos auswählen → „Aus Album entfernen…“. Die
  Fotos verlassen das Album samt ihrem Stapel und ihren Versionen; gelöscht wird nichts, sie bleiben
  in der Bibliothek. (Außerhalb eines Albums erscheint der Knopf nicht.)
- **Beim Bearbeiten:** Der Bereich **Alben** zeigt, in welchen Alben das Foto ist; „×“ entfernt
  es, „+ Zu Album hinzufügen…“ fügt Original und alle Versionen hinzu.

## Drucken

Im Viewer über das Drucker-Symbol, in der Bibliothek über die Auswahl → *Drucken…*, beim Entwickeln im
Menü ▾ neben *Speichern* (nimmt den aktuellen, auch ungespeicherten Stand) – oder `Strg+P`.

- **Papier** (A3–A6, 10 × 15, 13 × 18, 20 × 30, Letter), Ausrichtung, Rand oder randlos, 1–9 **Fotos pro
  Seite**, Kontaktabzug oder eine **feste Fotogröße** (so viele, wie auf das Papier passen, mit Schnittmarken).
- Ganzes Foto oder Fläche füllen, Exemplare, Beschriftung (Dateiname, Aufnahmedatum, Beschreibung). Die Vorschau zeigt
  jede Seite.
- **Drucken** öffnet den Druckdialog des Geräts. Der Server setzt die Seiten vorher mit 300 dpi zusammen.
  Im Dialog dasselbe Papier wählen und dort keine zusätzlichen Ränder.
- **Randlos:** Rand *Randlos* und Foto *Fläche füllen* – und im Druckertreiber ebenfalls *Randlos* (Windows/Chrome:
  „Über das Systemdialogfeld drucken“ → Einstellungen des Druckers). Für Canon SELPHY gibt es das Papier
  *Postkarte (10 × 14,8 cm)*.
- **Android / iPhone:** genauso; gedruckt wird auf jedem Drucker, den das Handy kennt. **Teilen …** gibt die Seiten
  als PDF an eine andere App, z. B. die des Druckerherstellers (braucht HTTPS).
- **Als PDF** speichert die Seiten in ihrer genauen Größe (höchstens 100 Seiten auf einmal).

In der Bibliothek und im Viewer wird das gedruckt, was dort zu sehen ist: die gespeicherte Version, ein JPEG
wie es ist, ein RAW entwickelt.

## Bewerten, Vergleichen, Stichwörter, Exportieren

- **Bewerten** in der Bibliothek (Maus über dem Foto oder Auswahl) und beim Entwickeln mit den
  Tasten `1`–`5`, `0` (keine Sterne), `P` (Favorit), `X` (ablehnen), `U` (zurücksetzen) oder über
  „★ Bewerten…“. Filter „Markierung“: ohne abgelehnte, nur Favoriten, nur abgelehnte.
- **Vergleichen:** 2–4 Fotos auswählen → „Vergleichen“ (oder `C`). Mausrad/Doppelklick/Pinch zoomt,
  Ziehen verschiebt – in allen Fotos gleichzeitig („Zoom koppeln“). `←`/`→` wählt das aktive Foto,
  `1`–`5`/`P`/`X` bewertet es, `Enter` öffnet es zum Bearbeiten, `Esc` schließt.
- **Stichwörter:** beim Entwickeln links im Bereich „Stichwörter & Beschreibung“ (Enter fügt hinzu,
  × entfernt, die Beschreibung wird beim Verlassen des Feldes gespeichert). Für viele Fotos:
  auswählen → „Stichwörter…“ (hinzufügen, entfernen, Beschreibung ersetzen). Gespeicherte
  Darkroom-Versionen bekommen die Stichwörter, die Beschreibung und die Bewertung des Originals.
- **Exportieren:** auswählen → „Exportieren…“, oder beim Entwickeln im Speichern-Menü
  „Exportieren / Herunterladen …“ (`Strg+Umschalt+E`, nimmt den aktuellen, auch ungespeicherten Stand).
  Entwickelt wird auf dem Server in voller Auflösung, danach startet der Download.
- **XMP mitexportieren:** legt neben jede Datei eine XMP gleichen Namens (`IMG_1.CR2` → `IMG_1.xmp`)
  mit Bewertung, Stichwörtern (auch hierarchisch), Beschreibung und Ort. Beim Format „Original“
  auf Wunsch mit den Darkroom-Einstellungen, so wie RAW-Programme sie lesen: Zuschnitt, Drehung,
  Ausrichten, Transformieren, Regler, Weißabgleich (über die Aufnahme-Farbtemperatur), Farbmischer,
  Color Grading, Gradationskurve, Schärfen, Rauschreduzierung, Vignette, Körnung, Objektivkorrektur.
  Masken, Retusche und Objektivunschärfe haben dort keinen Platz. Mit XMP kommt der Export als ZIP.

## Zusammenfügen: HDR und Panorama

Fotos auswählen → „Zusammenfügen…“:

- **HDR** (2–9 Belichtungen): richtet aus der Hand fotografierte Reihen automatisch aus
  (Merkmalspunkte + Homografie), bestimmt die Belichtungsunterschiede aus den Bildern selbst und
  verrechnet sie gewichtet im linearen Raum. „Geisterbilder entfernen“ (Niedrig/Mittel/Hoch) nimmt
  bewegte Bereiche nur aus der mittleren Belichtung. Beim ersten Öffnen wird Auto-Tonwert angewendet.
- **Panorama** (2–60 Fotos): Projektion Kugel, Zylinder oder Perspektivisch, Belichtungsausgleich
  zwischen den Fotos, weiche Übergänge, automatisch zuschneiden. Das Objektivprofil wird vorher
  angewendet (empfohlen).

Das Ergebnis ist ein **lineares DNG** (16 Bit, Rec.2020, mit dem vollen Dynamikumfang) mit den
EXIF-Daten des mittleren Fotos. Es wird in Immich hochgeladen (HDR auf Wunsch gestapelt mit der
Reihe) und lässt sich wie ein RAW entwickeln. Die Ausgangsfotos bleiben unverändert.

## KI-Entrauschen

Beim Entwickeln unter *Details → Rauschreduzierung → „KI-Entrauschen…“* oder für mehrere Fotos
in der Bibliothek („Entrauschen…“). Pro Foto entsteht ein neues DNG
„NAME-Enhanced-NR.dng“, gestapelt über dem Original; die Entwicklungseinstellungen werden
übernommen (die manuelle Rauschreduzierung steht dann auf 0). Die Stärke regelt, wie viel vom
Ergebnis des Netzes verwendet wird.

**Dateigröße** (Einstellungen → KI → „Entrauschte DNGs“, bei 32 Megapixeln): *Kompakt* (Standard, etwa 100 MB: 12 Bit mit
Tonwertkurve, verlustfrei gepackt, ohne sichtbaren Unterschied), *Verlustfrei* (etwa 140 MB, 16 Bit, identisch) oder *Klein*
(etwa 20 MB, JPEG-komprimiert, leichter Verlust). Gilt für neu entrauschte Fotos; HDR und Panorama bleiben unkomprimiert.
Alle DNGs von Darkroom enthalten das Bild außerdem als JPEG in voller Größe (etwa 5 MB). Darkroom zeigt in Bibliothek, Betrachter und Vergleich
immer dieses Bild. Immich selbst (Web und App) zeigt es nur, wenn dort *Administration → Einstellungen → Bildeinstellungen → Eingebettete Vorschau
bevorzugen* eingeschaltet ist; sonst entwickelt Immich das DNG selbst und hellt dunkle Fotos dabei bis zum 16-Fachen auf. Ältere DNGs
ohne diese Vorschau bekommen sie im Werkzeug „Entrauschte DNGs“.

Helle Flächen (z. B. eine weiße Tischdecke in einem dunklen Raum) bekommen keine Farbflecken:
Für das Netz wird ein dunkles Foto aufgehellt, helle Stellen landen dabei in einer weichen
Lichter-Kompression, in der schon winzige Abweichungen des Netzes zu blauen oder türkisen Flecken
würden. Kacheln mit solchen Flächen rechnet Darkroom deshalb ein zweites Mal mit weniger
Aufhellung (kostet etwas Zeit, nur wo nötig), echte Spitzlichter behalten die Werte des Fotos (dort
rauscht es kaum), und großflächig (gröber als 8 Pixel) bleiben Helligkeit und Farbe die des Fotos –
das Netz zieht warm beleuchtetes Weiß sonst gern Richtung Neutralweiß.

Verwendet wird **SCUNet** (Real-Noise-Modell, Apache-2.0, Kai Zhang et al.), das beim Bauen des
Images aus den offiziellen Gewichten nach ONNX umgewandelt wird (`tools/denoise_model/`).
Gerechnet wird mit onnxruntime:

- **Standard-Image** (`:latest`): auf dem Prozessor. Funktioniert überall, braucht für ein
  24-MP-Foto aber mehrere Minuten (läuft im Hintergrund).
- **CUDA-Image** (`:latest-cuda`): auf einer NVIDIA-Grafikkarte, deutlich schneller. Gebaut mit
  CUDA 12, damit auch Pascal-Karten wie die **GTX 1050 (2 GB)** laufen. Auf Unraid:
  1. Plugin **Nvidia-Driver** installieren (für GTX 10xx einen Treiber bis Version 580 wählen).
  2. Im Container: Repository `ghcr.io/schgucke87/darkroom-for-immich:latest-cuda`,
     *Extra Parameters* `--runtime=nvidia`, Variable `NVIDIA_VISIBLE_DEVICES` = GPU-ID aus dem Plugin.
  3. `DENOISE_GPU_MB` (Standard 1500) begrenzt den Grafikspeicher; bei 2 GB so lassen.

  Klappt der Start auf der Grafikkarte nicht, rechnet Darkroom automatisch auf dem Prozessor
  weiter; der Grund steht im Container-Log („CUDA session failed“). Geht der Grafikkarte
  *während* des Entrauschens der Speicher aus (oder meldet der Treiber einen Fehler), wird das
  Foto ohne Abbruch auf dem Prozessor fertig gerechnet und alle weiteren ebenfalls; der Dialog
  zeigt dann „CPU – GPU-Speicher reichte nicht“, im Log steht „GPU failed during denoise“.

### Rechen-Helfer: die Grafikkarte eines anderen PCs mitbenutzen

Steht im Heimnetz ein Windows-PC mit besserer NVIDIA-Karte, kann er die KI-Berechnungen übernehmen (einzeln, für eine
Auswahl und in „Auto verbessern“). Was genau, ist einstellbar: KI-Entrauschen, Tiefe (Objektivunschärfe, Himmel),
Entfernen und Motiv erkennen:

1. **Auf dem PC:** [Darkroom-Helfer-Windows.zip](https://github.com/schgucke87/darkroom-for-immich/releases/tag/windows-helfer)
   entpacken und „Darkroom-Helfer starten.bat“ öffnen. Der erste Start lädt einmalig rund 2 GB NVIDIA-Bibliotheken
   (Platzbedarf etwa 5 GB); ein aktueller NVIDIA-Treiber genügt, CUDA muss nicht installiert sein. Fragt die Firewall:
   nur *private* Netzwerke erlauben.
2. **In Darkroom:** *⚙ Einstellungen → KI → Rechen-Helfer*: Adresse und Schlüssel aus dem Fenster des Helfers eintragen,
   „Testen und speichern“. Der Test misst auch, wie lange ein 24-Megapixel-Foto dauert.

Schließen lässt den Helfer als Symbol neben der Uhr weiterlaufen; beendet wird er über „Beenden“ im Fenster oder per
Rechtsklick auf das Symbol. „Mit Windows starten“ und „Minimiert starten“ sind im Fenster wählbar. Neue Version: Helfer
beenden und die ZIP über den alten Ordner entpacken, die NVIDIA-Bibliotheken werden nicht neu geladen.

Ist der PC aus, der Helfer pausiert (Knopf im Fenster, z. B. zum Spielen) oder bricht er mitten im Foto ab, rechnet der
Server den Rest wie bisher. Solange der Helfer rechnet, bleibt die Karte im Server frei, und Immichs Aufgaben werden
fürs Entrauschen nicht angehalten. Gerechnet wird in einem eigenen Prozess: Nach jedem Foto geht der Arbeitsspeicher der
Karte zurück, ein Netz belegt höchstens 60 % des Grafikspeichers, und bei einer Pause oder nach 2 Minuten ohne Arbeit endet
der Prozess, RAM und Grafikspeicher sind dann ganz frei. Wächst sein RAM um mehr als 1,5 GB, startet er neu (Verbrauch je
Foto: `%LOCALAPPDATA%\DarkroomHelfer\helfer.log`). Den PC weckt
Darkroom nicht auf.

Der Helfer rechnet nur: Er bekommt das KI-Modell (einmal, per Prüfsumme geprüft) und verkleinerte Bilder oder Bildkacheln und schickt
das Ergebnis zurück. Er speichert keine Fotos und kennt Immich nicht. Die Übertragung ist unverschlüsselt und durch den
Schlüssel geschützt, also nur fürs Heimnetz gedacht: Anschluss 8790 nicht im Router freigeben. Darkroom legt den Schlüssel
in `/data/helper.json` ab (nicht in Sicherungen, nie an den Browser); alternativ kommt er aus der Variable `HELPER_KEY`.
Unter Linux läuft dasselbe Programm mit `pip install -r helper/requirements.txt` und `python helper/helper.py --console`.

### Grafikkarte oder Prozessor: KI-Berechnung einstellen

Unter *⚙ Einstellungen → KI → KI-Berechnung (Server)* lässt sich für jede KI-Aufgabe getrennt wählen,
wo gerechnet wird: **KI-Entrauschen**, **Tiefenerkennung** (Objektivunschärfe und Himmelsmaske)
und **Retusche** (Entfernen und Motivmaske) – *Automatisch* (Grafikkarte, wenn vorhanden),
*Grafikkarte* oder *Prozessor*. Dazu pro Aufgabe der **Rückfall auf den Prozessor**: an (Standard)
rechnet bei einem Fehler der Grafikkarte (Speicher voll, Treiber) ohne Abbruch auf dem Prozessor
weiter, aus zeigt den Fehler stattdessen an. Darunter steht, wo zuletzt gerechnet wurde. Die
Einstellung gilt für den Server (alle Geräte) und wird in `/data/ai_settings.json` gespeichert;
`DENOISE_DEVICE=cpu` gibt nur noch den Startwert fürs Entrauschen vor. `AI_GPU_MB` (Standard: wie
`DENOISE_GPU_MB`) begrenzt den Grafikspeicher für Tiefe und Retusche.

Ist der Grafikspeicher voll, etwa weil Immichs maschinelles Lernen gerade dieselbe Karte nutzt, räumt Darkroom
eigene Modelle weg und versucht es nach kurzen Pausen erneut: bis etwa 10 Sekunden lang, ohne Rückfall auf den Prozessor
bis etwa 2 Minuten. Erst danach greift der Rückfall, oder das Foto wird als „nicht möglich“ gemeldet.

**Arbeitsspeicher und Abstürze:** Ein RAW in voller Größe braucht beim Entwickeln bis etwa 1 GB, das KI-Entrauschen
bei 32 MP etwa 2 GB. Stapelaufträge starten solche Schritte nur gleichzeitig, solange genug frei ist (1 GB bleibt als
Reserve), sonst nacheinander. Beendet das System den Server trotzdem, startet er im Container von selbst neu (höchstens
5-mal pro Stunde), schreibt den Grund ins Log, zeigt ihn in der Aufgabenliste und setzt offene Aufträge fort – „Auto
verbessern“ dann ein Foto nach dem anderen. Ein Foto, bei dem es zweimal passiert, wird übersprungen.

**Immich währenddessen anhalten:** Unter Einstellungen → „Server“ lässt sich einschalten, dass Immichs Aufgaben ruhen,
solange Darkroom rechnet (Standard: aus). Wählbar sind der Anlass (nur KI-Entrauschen, oder auch „Auto verbessern“ für
eine Auswahl, HDR und Panorama) und die Aufgaben: Smart Search, Gesichter, Texterkennung und Videos sind vorgewählt.
Miniaturen besser weiterlaufen lassen, denn die KI-Automatik braucht Immichs Vorschaubild. Etwa 30 Sekunden nach der
letzten Berechnung geht es in Immich weiter, ebenso beim Beenden von Darkroom und nach einem Absturz, sobald Darkroom
wieder läuft. Was du selbst angehalten hast, bleibt angehalten. Nötig sind Immich 2.4 oder neuer und ein Admin-API-Key
mit `queue.update`. Immichs KI-Modelle bleiben nach der letzten Aufgabe noch etwa 5 Minuten geladen; mit
`MACHINE_LEARNING_MODEL_TTL` (Sekunden) am Immich-ML-Container geht es schneller.

Grafikspeicher: Nach jeder Berechnung gibt Darkroom den Arbeitsspeicher des Modells zurück (nur die
Gewichte bleiben – das hält auch den RAM bei Rechnungen auf dem Prozessor klein). Modelle, die eine
Weile nicht gebraucht wurden, verlassen die Karte ganz: einstellbar unter Einstellungen →
„KI-Berechnung“ → „Grafikspeicher freigeben“ (gleich nach der Berechnung, nach 1 Minute – Standard –,
nach 5 Minuten oder bis zum Neustart; Startwert auch per `AI_GPU_KEEP` in Sekunden: 15, 60, 300 oder 0).
Dort gibt es auch „Jetzt freigeben“. Passt ein Modell nicht mehr auf die Karte (etwa auf einer
2-GB-Karte, die Immich mitbenutzt), werden erst die gerade unbenutzten Modelle entfernt und es wird
noch einmal auf der Karte versucht; erst danach rechnet es (mit eingeschaltetem Rückfall) auf dem
Prozessor. Den CUDA-Grundbedarf (etwa 0,2–0,3 GB, sobald ein Modell einmal auf der Karte lief)
behält der Prozess bis zum Neustart.

## Objektivunschärfe (Bokeh)

Unter *Effekte → Objektivunschärfe*. Beim ersten Einschalten
schätzt ein neuronales Netz die Tiefe des Fotos (**Depth Anything V2 Small**, Apache-2.0, auf dem
Prozessor, ca. 1–3 s, danach im Cache). Daraus wird pro Pixel berechnet, wie stark es
verschwimmt – wie bei einem echten Objektiv wächst die Unschärfe mit dem Abstand zur Schärfeebene,
nach hinten und nach vorne. Während der Berechnung läuft ein Scan über das Foto; danach wird die
gefundene Tiefenkarte kurz eingeblendet. Schlägt sie fehl, gibt es „↻ Erneut versuchen“ (auch
„⌖ Fokus“ und „Tiefe“ starten einen neuen Versuch).

- **⌖ Fokus:** ins Bild klicken – diese Stelle (und alles in derselben Entfernung) bleibt scharf.
- **Unschärfe:** wie weit die Blende „offen“ ist; über 50 nimmt sie immer schneller zu. **Fokusebene:** Entfernung der Schärfe
  (0 = ganz hinten, 100 = ganz vorne). **Fokusbereich:** wie tief der scharfe Bereich ist.
- **Bokeh-Lichter:** helle Punkte (Lichter, Reflexe) werden zu runden, leuchtenden Scheiben mit
  klarerem Rand (bei 0 laufen sie weich aus).
- **Tiefe:** zeigt die Tiefenkarte (hell = nah); grün ist, was scharf bleibt.

Das scharfe Motiv „blutet“ nicht in den unscharfen Hintergrund, und ein unscharfer Vordergrund hat
einen weichen Umriss, der über das Motiv ausläuft. Klarheit, Lichter, Tiefen und Dunst rechnen im
unscharfen Bereich mit ebenso unscharfen Helligkeitskarten – sie zeichnen dort keine Konturen nach. An sehr feinen Kanten (Haare)
kann die geschätzte Tiefe ungenau sein – dann hilft ein größerer Fokusbereich.

## KI-Retusche: Entfernen, Himmel, Motiv

**Entfernen:** *Reparieren* öffnen (Q) – *Entfernen (KI)* ist dort voreingestellt (ohne Modell: Heilen) – und über das störende
Objekt malen – Person, Mülleimer, Stromleitung; die bemalte Fläche leuchtet rot. Beim Loslassen
füllt ein neuronales Netz (**LaMa**, Apache-2.0, auf der Grafikkarte oder dem Prozessor – siehe
„KI-Berechnung einstellen“ –, auf dem Prozessor ca. 2–5 s) die Stelle passend zur Umgebung. So
lange läuft über die bemalte Fläche ein Scan wie bei der Tiefenerkennung, mit „Wird entfernt …“
und der Zeit; danach blendet das Ergebnis weich über. (Das LaMa-Modell aus opencv_zoo hat 8-Bit-Gewichte, die die
Grafikkarte nicht verarbeiten kann; beim Bauen des Images werden sie einmal in normale
Gleitkommazahlen umgerechnet – `tools/lama_model/` –, das Netz bleibt dasselbe.) Am besten das Objekt ganz und etwas großzügiger bedecken
(auch den Schatten). Jede Entfernung baut auf den vorigen auf, „Letzte zurücknehmen“, „Alle“ und
Rückgängig (Strg+Z) nehmen sie zurück. Vorher/Nachher zeigt das Foto ohne Entfernungen.
Gerechnet wird auf dem Original (RAW: auf den Rohdaten), das Ergebnis jeder Entfernung bleibt auf
dem Server im Cache – Speichern und Export rechnen das Netz nicht neu. Bei sehr großen Flächen
(mehr als etwa ein Viertel des Bildes) wird die Füllung weicher; dann lieber in mehreren Zügen
entfernen. Entfernungen gehören zum Foto: Vorgaben, „Einstellungen kopieren“ und
Synchronisieren übertragen sie nicht.

**KI-Masken:** unter *Masken* „+ Himmel“ und „+ Motiv“. Der Himmel wird aus der Tiefenkarte (die
auch die Objektivunschärfe nutzt: der Himmel liegt „unendlich weit“) und den Farben erkannt, mit
Kanten, die Ästen und Bergrücken folgen. Nur was praktisch unendlich weit liegt, zählt als Himmel –
entfernte Baumreihen, Häuser und Wiesen nicht, auch wenn etwas sehr nah vor dem Objektiv steht;
Blattgrün wird nie als Himmel genommen, Lücken im Laub schon. Das Motiv (das Hauptobjekt im Bild) mit **ISNet**
(Apache-2.0). Beides dauert beim ersten Mal 1–4 s (währenddessen läuft der Scan über das Foto, danach
leuchtet die gefundene Fläche kurz auf) und wird dann pro Foto gespeichert. Die Masken
lassen sich wie alle anderen umkehren („alles außer dem Himmel“), mit dem Pinsel ergänzen und auf
einen Helligkeitsbereich begrenzen. Beim Synchronisieren auf andere Fotos wird der Himmel dort
jeweils neu erkannt.

## Schnelles Laden

- **Sofort ein Bild:** Beim Öffnen erscheint sofort Immichs fertige Vorschau, bis die bearbeitbare
  Version da ist.
- **Bearbeiten mit Immich-Vorschau** (Standard; ⚙ Einstellungen → Bearbeiten → „Bearbeiten mit“): Statt auf die
  Vorschau aus dem Original zu warten, wird Immichs fertiges Vorschaubild (ca. 1440 px) direkt im
  Browser bearbeitbar gemacht – das Foto ist sofort da, und der Server muss nichts entwickeln oder
  übertragen. Gleichzeitig lädt der Server im Hintergrund das Original, damit die 1:1-Ansicht
  beim Hineinzoomen schnell aus voller Auflösung kommt; gespeichert wird immer aus dem Original.
  - *JPEG, HEIC …:* Das Vorschaubild ist das Foto selbst – kein Unterschied zur normalen Vorschau
    (nur kleiner; auf sehr großen Bildschirmen kommt die volle Auflösung früher vom Server).
  - *RAW:* Immichs Vorschau ist das JPEG der Kamera. Es wird durch die umgekehrte Darkroom-
    Tonkurve zurückgerechnet, sodass alle RAW-Regler sofort wie gewohnt wirken. Im Hintergrund
    wird das RAW entwickelt („RAW wird entwickelt…“ oben links) und ersetzt die Vorschau nach ein
    paar Sekunden; Lichter (die im JPEG schon beschnitten sind) und die Farbabstimmung der Kamera
    können sich dabei noch leicht ändern.
- **Vorschaugröße** (⚙ Einstellungen): Groß 2048 px, Mittel 1536 px (etwa halb so viele Daten),
  Klein 1024 px (etwa ein Viertel). „Automatisch“ nimmt am Rechner Groß, am Handy 1280 px.
  1:1-Ansicht und Speichern nutzen immer die volle Auflösung.
- **Kompakte Übertragung:** Die Vorschaudaten werden verlustfrei kompakter übertragen
  (bei 2048 px etwa 10–13 MB statt 22 MB).
- **Vorschau-Cache:** Fertige Vorschauen liegen auf dem Server in `/data/proxies`. Ein Foto, das
  schon einmal offen oder vorgeladen war, ist in Sekundenbruchteilen wieder da – ohne neue
  RAW-Entwicklung.
- **Schnellere RAW-Vorschau:** Für die Vorschau wird ein RAW in halber Auflösung entwickelt (etwa doppelt
  so schnell). Die volle Entwicklung passiert erst für die 1:1-Ansicht oder beim Speichern.

## Touch-Gesten

Funktionieren immer – am Handy, auf Tablets und auf Touch-Laptops, auch im Desktop-Layout:
wischen = nächstes/vorheriges Foto (das Foto folgt dem Finger, das nächste gleitet sichtbar herein;
kurzes Wischen federt zurück), zwei Finger = zoomen, Doppeltippen = 1:1, gedrückt halten = Vorher,
waagerecht über eine Reglerzeile ziehen = Regler verstellen, in der Bibliothek lange drücken = auswählen.

## Arbeiten im Fluss: bearbeiten, weiter, später speichern

- **Entwürfe:** Bearbeiten und einfach zum nächsten Foto weiterschalten – die Änderungen bleiben als
  Entwurf beim Foto (auf dem Server, auch nach einem Neustart). In der Bibliothek sind solche Fotos
  mit „✎ Entwurf“ markiert; der Umschalter **✎ Entwürfe** über den Fotos zeigt alle (am Computer nur
  da, wenn es welche gibt).
- **Gesammelt speichern:** Oben in der Bibliothek speichert „✎ N Entwürfe speichern“ alle Entwürfe
  auf einmal in Immich. Das läuft im Hintergrund nacheinander (Anzeige oben „Speichert 2/5“); du
  kannst währenddessen weiterarbeiten, auch die App schließen.
- **Automatisch speichern** (⚙ Einstellungen → „Beim Weiterschalten automatisch speichern“): Beim
  Wechsel zum nächsten Foto wird das bearbeitete Foto im Hintergrund gespeichert. Unveränderte
  Fotos werden nicht gespeichert; eine bestehende Version wird aktualisiert. Springst du gleich
  wieder zurück (z. B. mit der Zurück-Taste von Android), wartet das Foto, bis es gespeichert ist –
  es entsteht keine zweite, identische Version (der Server prüft das zusätzlich).
- **Foto-Infos:** Das ⓘ oben rechts auf dem Foto (oder `I`) blendet die wichtigsten Daten ein –
  Aufnahmezeit, Kamera und Objektiv, Brennweite/Blende/Zeit/ISO, Auflösung, Format, Dateigröße,
  Ort und welche Version du bearbeitest. Die Einstellung bleibt für das Gerät gespeichert.
- **✕ Verwerfen** (neben „Speichern“, nur sichtbar bei ungespeicherten Änderungen): zurück zum
  gespeicherten Stand – zur Version, die du bearbeitest, oder zum unbearbeiteten Foto. Der Entwurf
  wird gelöscht, es wird nichts gespeichert, auch nicht automatisch. „↶ Rückgängig“ holt die
  Änderungen zurück.
- **Original ersetzen** (Speichern-Menü, rötlich): ersetzt das Original in Immich durch das bearbeitete
  Foto – gedacht z. B. für Fotos, die nur gedreht werden mussten. Wurde **nur gedreht oder gespiegelt**,
  ist das bei JPEG, TIFF und DNG **verlustfrei**: Die Datei bleibt Bit für Bit erhalten, nur die
  Ausrichtungs-Angabe ändert sich. Sonst wird das Foto in voller Auflösung neu berechnet (Format und
  Qualität aus den Einstellungen; bei RAW geht die RAW-Datei damit verloren). Alben, Favorit,
  Stichwörter, Bewertung, Beschreibung, Ort und ein Stapel gehen auf die neue Datei über, Personen
  erkennt Immich neu. Das alte Original kommt in den Papierkorb von Immich (dort wiederherstellbar).
  Nicht möglich bei Live-Fotos und solange gespeicherte Versionen existieren
  (`POST /api/replace-original/{id}`).
- **Versionen im Viewer:** Hat ein Foto gespeicherte Versionen, zeigt der Viewer unten eine Leiste mit
  Miniaturen von Original und allen Versionen (auch wenn man eine Version ansieht). Antippen wechselt
  die Ansicht, 🗑 löscht eine Version (Papierkorb von Immich, wiederherstellbar; wird die gerade gezeigte
  gelöscht, erscheint die neueste übrige bzw. das Original). Auch die übrigen Fotos des Stapels (JPEG vom
  Handy, Kamera-RAW, entrauschtes DNG …) haben ein 🗑 – nur das Foto, auf dem gespeicherte Versionen
  aufbauen, nicht, solange es diese Versionen gibt.
  **⇆ Vergleichen** am Ende der Leiste öffnet Original, alle Versionen und die übrigen Fotos des Stapels
  nebeneinander (bis zu 6; bei mehr das gerade gezeigte und die nächsten), jeweils beschriftet
  („Original“, „Version 2“, „Entrauscht“). Zoom und Ausschnitt sind gekoppelt – Mausrad, Doppelklick
  oder Zwei-Finger-Zoom in einem Bild zeigt in allen dieselbe Stelle; beim Hineinzoomen wird die volle
  Auflösung nachgeladen (bis 2 Bildschirmpunkte pro Foto-Pixel, z. B. um Rauschen zu vergleichen). Ausnahme: ein KI-entrauschtes DNG geht samt den
  darauf gespeicherten Versionen (die Rückfrage nennt sie), z. B. um mit einer neueren Darkroom-Version
  noch einmal zu entrauschen; das Kamera-RAW bleibt dabei. Der Pfeil klappt die Leiste ein – das bleibt
  gespeichert; sie sitzt immer über dem Filmstreifen.
  Die Reihenfolge ist fest, egal welches Foto des Stapels man gerade ansieht. Vorne steht das Foto, dessen
  Version oben im Stapel liegt. Ein KI-entrauschtes DNG heißt „Entrauscht“ (z. B. „DNG aus CR2“), ein
  HDR „HDR“ und ein Panorama „Panorama“, statt als zweites „Original“ zu erscheinen. Ältere Versionen
  anderer Fotos des Stapels stehen direkt hinter ihrem Foto, als „Version 1 · von CR2“.
  Die Leiste zeigt auch die übrigen Fotos eines Immich-Stapels – etwa das iCloud-JPEG und das per
  *Originale zuordnen* daneben gelegte Kamera-Original (beschriftet mit Dateityp, „oben im Stapel“ markiert
  das Titelbild); sie erscheint daher auch ohne gespeicherte Versionen.
- **Zurück zum Original:** der kleine Pfeil neben „Verwerfen“ (wie beim Speichern-Button) öffnet ein Menü:
  *Änderungen verwerfen* (zurück zum gespeicherten Stand), *Zurück zum Original* (alle Regler auf
  Standard, Speichern legt eine neue Version an – die gespeicherten bleiben), jede gespeicherte
  Version zum Weiterbearbeiten und *Original vergleichen* (Vorher). Alles lässt sich mit ↶ zurücknehmen.
  Ganz unten: **Alle Versionen löschen** – nach Rückfrage kommen alle gespeicherten Versionen in den
  Papierkorb von Immich (dort wiederherstellbar), Stapel und Entwurf werden aufgelöst, nur das Original
  bleibt. Zurück landet man beim Original bzw. in der Übersicht, die nur noch das Original zeigt
  (`DELETE /api/versions/{id}`).
- **Auswählen:** „Auswählen“ (oder Strg-/Umschalt-Klick, auf Handy/Tablet ½ s lange drücken) markiert mehrere
  Fotos. Danach: **Speichern** (nur die mit Entwurf), **Auto verbessern…** oder **Einstellungen übertragen…**
- **Rechtsklick auf ein Foto** (Maus) öffnet ein Kontextmenü: bewerten, ansehen, bearbeiten, Auto verbessern,
  entrauschen, Einstellungen übertragen, Versionen, Album, Stichwörter, herunterladen, exportieren, drucken,
  Aufnahmedaten, auswählen, löschen. Auf einem ausgewählten Foto gilt es für die ganze Auswahl, sonst nur für
  dieses Foto; die Auswahl startet dabei nicht mehr von selbst. Auch in der Ansicht (ohne Löschen).
- **Auto verbessern** (Auswahl): wendet ein Auto-Profil auf jedes ausgewählte Foto an – genau wie der
  Auto-Knopf, samt den KI-Masken des Profils (Himmel, Motiv, Hintergrund), der Szene der KI-Automatik
  und dem Fokuspunkt der Bokeh-Profile. Das läuft komplett auf dem Server (`app/auto.py` rechnet
  dieselben Schritte mit denselben Zahlen wie der Auto-Knopf im Browser, gemessen an der
  Server-Vorschau), mehrere Fotos gleichzeitig (halb so viele wie CPU-Kerne, `AUTO_WORKERS`): Die App darf dabei geschlossen werden.
  Nutzt das Profil KI, läuft es **in Schritten**: für je 25 Fotos erst alle prüfen (Szene, Rauschen), dann alle
  entrauschen, dann alle KI-Masken, zuletzt die Regler. So verdrängen sich die Modelle auf einer kleinen
  Grafikkarte nicht gegenseitig. Einstellungen → „Server“: Schritte an/aus, 10, 25, 50 oder 100 Fotos je Block.
  Beim Abbrechen bleiben schon entrauschte DNGs erhalten und werden beim nächsten Mal wiederverwendet. Der
  Fortschritt steht in der Aufgabenanzeige oben (auch auf anderen Geräten), die Fotos, an denen gerade
  gerechnet wird, tragen ein Schild, dort gibt es auch *Abbrechen* (ohne Schritte werden die angefangenen Fotos noch fertig). Wer das Foto öffnet, an dem gerade gerechnet
  wird, wartet kurz, bis es fertig ist. Ergebnis wahlweise
  als Entwurf oder gleich im Hintergrund in Immich gespeichert; Zuschnitt, eigene Masken und
  Reparaturen bleiben.
- **Einstellungen übertragen**: Vorlage ist das erste ausgewählte Foto,
  die kopierten Einstellungen oder das zuletzt bearbeitete Foto. Du wählst, was übertragen wird
  (Weißabgleich, Tonwert, Präsenz, Kurve, HSL, Color Grading, Details, Effekte). Zuschnitt und
  Drehung jedes Fotos bleiben erhalten. Die Fotos bekommen die Einstellungen als Entwurf.

**Speichern im Hintergrund** läuft als Warteschlange: ein Foto nach dem anderen. Auf dem Server
entwickelt außerdem immer nur ein Speichern, Export oder „Original ersetzen“ gleichzeitig in voller
Größe – jede Entwicklung nutzt ohnehin alle Kerne, und so bleibt die Speicherspitze die eines Fotos.
Wer im Editor auf *Speichern* drückt, während die Warteschlange läuft, ist als Nächstes dran (nicht
erst nach der ganzen Schlange); das Hochladen zu Immich läuft dabei schon neben der nächsten
Entwicklung. Ein Tipp auf die Anzeige „Speichert 2/5“ oben öffnet ein kleines Fenster mit
Vorschaubildern: was gerade gespeichert wird, was wartet (✕ nimmt ein Foto aus der Schlange, sein
Entwurf bleibt), was fertig oder fehlgeschlagen ist; ein Tipp auf ein Foto öffnet es im Editor.

**Während gespeichert wird** zeigen Kachel und Viewer schon die bearbeitete Fassung (im Browser aus
dem Editor erzeugt) mit dem Hinweis *Speichert…* – nicht das alte Foto. Hat Immich das Vorschaubild
der neuen Version noch nicht erstellt, liefert Darkroom so lange ein eigenes aus der gespeicherten
Datei (wird vom Browser nicht behalten, Immichs ersetzt es, sobald es da ist). Die Adressen der
Vorschaubilder enthalten Immichs Thumbhash: ein neues Bild hat eine neue Adresse, der Browser zeigt
kein veraltetes aus seinem Speicher.

**Neustart und Update unterbrechen nichts:** Speichern in Immich, „Auto verbessern“ für mehrere
Fotos und KI-Entrauschen merken sich ihre Warteschlangen in `/data/jobs`. Startet der Container neu
(z. B. bei einem Update), laufen sie von selbst dort weiter, wo sie aufgehört haben: Erledigte Fotos
kommen nicht noch einmal dran, das Foto, an dem gerade gerechnet wurde, wird neu begonnen, und ein
entrauschtes DNG, das es noch nach Immich geschafft hat, wird wiederverwendet statt doppelt erzeugt.
Ein abgebrochener Auftrag bleibt abgebrochen. HDR und Panorama startest du nach einem Neustart neu.

**Benachrichtigungen** (⚙ Einstellungen → Benachrichtigungen, je Gerät): eine Nachricht aufs Handy
oder den Rechner, wenn Darkroom im Hintergrund fertig ist – auch wenn die App geschlossen ist (Web
Push). Wahlweise **wenn alle Aufgaben fertig sind** (eine Nachricht mit allem, was erledigt wurde,
z. B. „Auto verbessern: 12 Fotos als Entwurf · Speichern in Immich: 12 Fotos gespeichert“; mit
Fehlschlägen im Titel) oder **bei jeder fertigen Aufgabe**. Ein Tipp auf die Nachricht öffnet
Darkroom mit der Aufgabenliste. „Test-Benachrichtigung“ prüft es sofort. Voraussetzungen: Aufruf
über **HTTPS** (wie beim Installieren als App); auf iPhone/iPad nur in der installierten App (ab
iOS 16.4). Die Nachrichten gehen verschlüsselt über den Push-Dienst des Browsers (Google, Apple,
Mozilla); der Server braucht dafür Internetzugang. Seine Schlüssel und die angemeldeten Geräte liegen
in `/data/push`.

**Was Immich gerade tut:** Der grüne Punkt oben rechts (Verbindung zu Immich) wird zu einer
pulsierenden Zahl, solange Immich im Hintergrund arbeitet – Miniaturen erzeugen, Metadaten lesen,
Videos umwandeln, Smart Search, Gesichter, Duplikate, Texterkennung, Bibliotheken scannen; die Zahl
ist alles, was noch offen ist. Ein Klick darauf listet die Warteschlangen („Miniaturen · 2 in Arbeit ·
1.200 warten“). Dafür muss der API-Key einem **Admin** gehören und die Berechtigung `queue.read`
haben (Immich vor 2.4: `job.read`; mit „Alle“ Berechtigungen passt es). Fehlt sie, bleibt der Punkt
einfach grün und die Liste sagt, was fehlt.

**Alle Hintergrundaufgaben** erscheinen in derselben Anzeige oben: KI-Entrauschen, HDR/Panorama,
Export, Video speichern, die Suchen und Korrekturen der Werkzeuge (falsch gedreht, falsche RAWs),
Import und „XMP/AAE neu einlesen“ – auch wenn sie auf einem anderen Gerät gestartet wurden. Läuft
eine, steht dort z. B. „Entrauschen 40 %“, bei mehreren „3 Aufgaben“. Der Tipp darauf öffnet die
Aufgabenliste mit Fortschrittsbalken; fertige bleiben eine halbe Stunde darin (Anzeige dann
„✓ Aufgaben“, bei Fehlern „! Aufgaben“) mit *Öffnen* (das neue DNG/Video), *Herunterladen* (Export)
oder *Anzeigen* (das Werkzeug). Ist eine Aufgabe fertig, meldet Darkroom das kurz.
*Fertige ausblenden* leert die Liste.

**Fortschritt:** Die Prozente steigen auch, während ein einzelnes Foto entrauscht wird (ab 30 Fotos mit einer Nachkommastelle).

**Restzeit:** Bei laufenden Aufgaben steht „noch ca. 12 Min.“ (geschätzt; die Uhrzeit im Tooltip). Suchen, Import und
Export rechnen mit dem Tempo der letzten zwei Minuten; haben sie mehrere Teile, gilt die Zeit nur für den laufenden
(„dieser Schritt: …“). Fürs Entrauschen, „Auto verbessern“, HDR/Panorama und das Speichern merkt sich Darkroom, wie
lange ein Foto auf diesem Server dauert (`jobs/times.json`, je Rechenort getrennt); ohne Erfahrungswert erscheint die Zeit,
sobald das erste Foto ein Stück weit ist (`app/eta.py`).

**Fotos, an denen eine Aufgabe läuft**, tragen in Bibliothek und Alben oben links ein kleines
Schild: *Auto …*, *Entrauschen …*, *HDR …*, *Speichert …* mit Kreisel, solange gerechnet wird;
*Auto · wartet* oder *Speichern · wartet* für die, die in der Schlange als Nächstes dran sind.

API: `GET /api/drafts`, `POST /api/sync`, `POST /api/batch` / `GET /api/batch` / `DELETE /api/batch/{id}`, `GET /api/tasks`, `POST /api/tasks/clear`.

## Einstellungen

Über das **Zahnrad** oben rechts (oder „Einstellungen …“ im Speichern-Menü): Exportformat
(JPEG/16-Bit-TIFF), JPEG-Qualität, ob neue Versionen standardmäßig mit dem Original gestapelt
werden, und das Vorladen (Automatisch / Komplett im Browser / Nur Server / Aus).
Was das Bearbeiten betrifft, gilt auf **allen Geräten** gleich und liegt auf dem Server
(`/data/shared_settings.json`): Öffnen in (Ansicht/Editor), Auto-Profil beim Öffnen, Bedienfeld
auf dem Handy, Bildquelle, KI-Effekte, Format, Qualität, Stapeln und automatisches Speichern.
**Pro Gerät** (im Browser) bleiben die Ansicht der Bibliothek, die Größe der Vorschaubilder,
die Vorschaugröße im Editor und das Vorladen – Handy und Computer brauchen da oft anderes.
Ändert ein Gerät etwas, während der Server nicht erreichbar ist, gibt es seinen Stand beim
nächsten Öffnen weiter.

## So wird gespeichert

1. Das Foto wird auf dem Server in voller Auflösung entwickelt (JPEG oder 16-Bit-TIFF, sRGB).
2. EXIF-Daten (Kamera, Objektiv, Aufnahmedatum, GPS) werden mit `exiftool` aus dem Original übernommen.
3. Das Ergebnis wird als **neues Asset** in Immich hochgeladen, mit gleichem Aufnahmedatum.
4. Alben und geteilte Links werden vom Original übernommen (`PUT /assets/copy`), Favorit, Bewertung,
   Beschreibung, Ort und Stichwörter auch von der bisher obersten Version im Stapel – Immich setzt sie
   nur dort.
5. Bearbeitung und Original werden **gestapelt**, die Bearbeitung liegt oben.
6. Das „Rezept“ (alle Regler) wird als Asset-Metadatum `darkroom` am Original gespeichert.
   Öffnest du das Foto später wieder, sind alle Regler wie zuvor.

### Versionen / Duplikat speichern

Ein Foto kann mehrere gespeicherte Versionen haben (z. B. Farbe und Schwarzweiß). Beim Speichern
Der Knopf **Speichern** hat einen kleinen Pfeil ▾ mit weiteren Möglichkeiten:

- **Speichern** – aktualisiert die gerade bearbeitete Version (die alte Datei wandert in den
  Immich-Papierkorb) bzw. legt beim ersten Mal Version 1 an.
- **Als Duplikat speichern** (`Strg+Umschalt+S`) – zusätzliche Version; die bisherige bleibt
  erhalten (Dateiname `…_edit2.jpg`, `…_edit3.jpg`, …).
- **Duplikat als eigenständiges Foto / im Stapel speichern** – wie oben, aber mit der jeweils
  anderen Stapel-Einstellung.

Unter **Versionen** (links bzw. am Handy unter „Vorgaben“) wechselst du zwischen den Versionen;
jede behält ihre eigenen Regler. „Neue Version vom Original“ beginnt bei den Standardwerten.
Öffnest du in Darkroom eine gespeicherte Version direkt, wird das Original mit genau dieser
Version geöffnet. **🗑** neben einer Version löscht sie: die Datei kommt in den Papierkorb von
Immich (dort wiederherstellbar), der Stapel wird ohne sie neu gebaut, das Original bleibt
unverändert. Wird eine Version in Immich gelöscht, verschwindet sie ebenfalls aus der Liste.
Alle Versionen liegen zusammen mit dem Original in einem Stapel; die zuletzt gespeicherte oben.

**Nicht stapeln:** Beim Speichern kannst du statt „Mit dem Original stapeln“ auch „Als
eigenständiges Foto“ wählen – auch beim ersten Speichern. Die Bearbeitung erscheint dann in Immich
als zweites Foto neben dem Original; die Regler bleiben trotzdem in Darkroom abrufbar.

**Bibliothek:** Wie in der Immich-Zeitleiste zeigt Darkroom von einem Stapel nur das oberste Foto
(mit Anzahl ▤). Die Immich-Suche liefert keine Stapel-Infos, deshalb liest Darkroom die Stapel
einmal pro Minute über `GET /stacks` (Berechtigung `stack.read`).

## Geotagging mit Dawarich

Unter **Werkzeuge → Geotagging (Dawarich)** bekommen Fotos (und Videos) ohne Standort die Position,
die dein [Dawarich](https://dawarich.app)-Server zur Aufnahmezeit aufgezeichnet hat. Voraussetzung:
`DAWARICH_URL` und `DAWARICH_API_KEY` im Container setzen.

- **Zuordnung:** Liegen vor und nach der Aufnahme Dawarich-Punkte innerhalb des Zeitabstands
  (Standard 30 Minuten), wird zwischen ihnen interpoliert, sonst der nächste Punkt genommen.
  Ungenaue Punkte lassen sich ausfiltern.
- **Zeitzone:** Viele Kameras speichern keine Zeitzone – Immich behandelt die Uhrzeit dann wie
  UTC. Für solche Fotos gilt die eingestellte Zeitzone (Standard Europe/Berlin, Sommerzeit wird
  berücksichtigt). Fotos mit Zeitzone (Handys) werden exakt zugeordnet.
- **Von Hand:** Zeitraum wählen → Liste mit gefundenem Standort (Link zur Karte) → auswählen →
  „Standorte übernehmen“.
- **Automatisch:** Alle N Stunden werden neu hochgeladene Fotos ohne Standort geprüft und getaggt
  („Jetzt ausführen“ startet sofort). Der erste Lauf prüft die Uploads der letzten 30 Tage.
- Geschrieben wird über die Immich-API (Karte, Orte und Suche funktionieren sofort); die
  Originaldatei bleibt unverändert. Fotos mit Standort werden nie verändert.
- Mit Darkroom gespeicherte Bearbeitungen übernehmen den Standort des Originals.
- **Beim Bearbeiten:** Der Bereich **Standort** (links, am Handy unter „Vorgaben“) zeigt den
  Standort mit kleiner Karte. „Mit Dawarich taggen“ fragt Dawarich nach der Position zur
  Aufnahmezeit; „Standort übernehmen“ setzt sie für das Original und alle seine Versionen. Ohne
  passenden Punkt steht dort, warum (z. B. „nächster Punkt 45 min entfernt“) – der nächste Punkt
  lässt sich trotzdem übernehmen.
- **Bibliothek:** Jede Miniatur zeigt, ob ein Standort vorhanden ist (grüne Stecknadel) oder nicht
  (graue, durchgestrichene).

## Aufräumen: Originale löschen, Bearbeitung behalten

Unter **Werkzeuge → Originale mit Bearbeitung** listet Darkroom alle Originale, zu denen eine mit
Darkroom gespeicherte Bearbeitung existiert, mit Dateigröße und Summe (Filter „Nur RAW-Originale“).
Ausgewählte Originale wandern in den **Immich-Papierkorb**:

- Vorher prüft Darkroom bei jedem Foto erneut, ob die Bearbeitung in Immich noch existiert und auf
  dieses Original verweist. Sonst wird es übersprungen.
- Speicherplatz wird erst frei, wenn der Papierkorb geleert ist. Bis dahin lassen sich die Originale
  in Immich wiederherstellen.
- Danach ist kein Nachbearbeiten mit den alten Reglern mehr möglich, denn die Einstellungen hängen am Original.
  Öffnest du die Bearbeitung später in Darkroom, wird sie als eigenständiges Foto geöffnet.
- Originale aus externen Bibliotheken werden angezeigt, sind aber nicht auswählbar, weil Löschen dort keinen Platz freigibt.

Gefunden werden Bearbeitungen über den Dateinamen (`*_edit.*`) und den Verweis auf das Original
in den Immich-Metadaten, also auch solche, die vor dieser Funktion gespeichert wurden.

**Fotos löschen:** In Bibliothek oder Album Fotos auswählen → **Löschen…** (oder Taste Entf).
Eine Kachel steht für ihren ganzen Stapel: Mit gelöscht werden die anderen Dateien des Stapels
(RAW, JPEG, KI-Ergebnisse) und die gespeicherten Versionen eines Originals. Der Dialog nennt vorher,
wie viele Dateien (davon RAW, Versionen) und wie viel Platz das sind. Alles kommt in den Papierkorb
von Immich und lässt sich dort wiederherstellen. Fotos externer Bibliotheken bleiben. Einzelne
Dateien eines Stapels löscht man über **Versionen…**.

**Aus der Auswahl:** In Bibliothek oder Album mehrere Fotos auswählen → **Originale löschen…**.
Ausgewählte Versionen (oder Stapel mit der Version oben) stehen für ihr Original. Vor dem Dialog
und noch einmal direkt vor dem Verschieben prüft Darkroom bei jedem Original, ob mindestens eine
gespeicherte Version in Immich existiert, die nicht im Papierkorb liegt und in ihren Metadaten auf
genau dieses Original verweist. Fotos ohne solche Version werden übersprungen, der Dialog nennt
jeweils den Grund. Externe Bibliotheken bleiben ebenfalls unangetastet.

**Versionen aufräumen:** In Bibliothek oder Album Fotos auswählen → **Versionen…**. Die Übersicht
zeigt je Foto alle Dateien seines Stapels und seiner gespeicherten Versionen als Miniaturen (Maus
darüber bzw. am Handy gedrückt halten zeigt sie groß). Einzelne lassen sich markieren und in den
Papierkorb von Immich verschieben. Zwei Schnellwahlen:
- **Nur die aktuellste Version behalten** – je Foto bleibt die zuletzt gespeicherte Version (und
  jedes RAW); ältere Versionen und andere Fotos des Stapels (z. B. das JPEG) werden markiert.
- **Nur entrauschtes RAW behalten** – bei Fotos mit KI-entrauschtem RAW werden Versionen,
  andere Fotos des Stapels und das Kamera-RAW markiert; nur das entrauschte DNG bleibt.

Kamera-RAWs (🔒) lassen sich nicht einzeln markieren. Ein Kamera-RAW löscht nur „Nur entrauschtes
RAW behalten“, und der Server prüft dabei, dass im Stapel ein entrauschtes RAW bleibt. Ein
**KI-entrauschtes DNG** („KI-entrauscht“) lässt sich dagegen einzeln markieren und löschen – es
lässt sich jederzeit neu erzeugen, z. B. um mit einer neueren Darkroom-Version noch einmal zu
entrauschen; nur Kamera-RAW und entrauschtes RAW eines Fotos gehen nie beide zugleich. Ein Foto,
auf dem Versionen aufbauen, geht nur zusammen mit diesen Versionen.

## Sicherung

Fotos, Versionen und ihre Bearbeitungsschritte speichert Darkroom in Immich (als Fotos bzw. als
Metadaten in Immichs Datenbank – deren Sicherung deckt sie ab). Nur in Darkroom liegen: **Entwürfe**
(nicht gespeicherte Bearbeitungen), **eigene Vorgaben**, **Auto-Profile**, **Server- und
KI-Einstellungen**, die **geteilten Einstellungen** und eine Kopie der **Geräte-Einstellungen** (des zuletzt geänderten Geräts).

Unter *Einstellungen → Sicherung*:
- **Automatisch sichern** alle *N* Tage (Standard 7), die letzten *K* automatischen Sicherungen bleiben
  (Standard 10). Abgelegt als `darkroom-backup-JJJJMMTT-hhmmss.zip` in `/data/backups` – oder in einem
  eigenen Ordner: in Unraid „Backups“ (→ `/backups`) einbinden, z. B. auf ein anderes Share, oder
  `BACKUP_DIR` setzen.
- **Jetzt sichern**, **Exportieren** (frische Sicherung herunterladen), **Importieren** (eine solche
  Datei wiederherstellen) und **Wiederherstellen**, **Herunterladen**, **Löschen** in der Liste.
- Beim Wiederherstellen wird der Stand davor automatisch gesichert („vor Wiederherstellen“). Entwürfe
  werden *zusammengeführt* (gleiches Foto: der aus der Sicherung) oder *ersetzt*; wahlweise übernimmt
  das Gerät auch die Geräte-Einstellungen aus der Sicherung.
- Von Hand gemachte Sicherungen bleiben, bis du sie löschst. Caches (Vorschauen, Originale, KI-Masken)
  gehören nicht hinein – sie entstehen bei Bedarf neu.

## Importieren: Speicherkarte, Ordner, Handy

**Bibliothek → Import** lädt Fotos und Videos aus dem Browser nach Immich, ohne weiteres Programm:

- **Am Handy (Android):** Speicherkarte per USB-C-Kartenleser anstecken, „Dateien wählen“, links
  im Menü die Karte öffnen (z. B. „EOS_DIGITAL“), in `DCIM` den Kameraordner, ein Foto lange
  drücken und im ⋮-Menü „Alle auswählen“. Die Auswahl fragt nach Dateiendungen, nicht nach
  „Bildern“ – sonst würde Android CR3-Dateien ausblenden.
- **Am Rechner:** zusätzlich „Ordner wählen“ (z. B. `DCIM` der Karte, mit Unterordnern) oder
  Dateien und Ordner einfach auf das Fenster ziehen.
- Nur Fotos und Videos werden genommen; Kameradateien (`CTG`, `THM`, `._…`) bleiben liegen.
- **RAW+JPEG** derselben Aufnahme: stapeln (JPEG oben, das RAW als Original darunter – wie bei
  *Originale zuordnen*, Bearbeiten nimmt also das RAW), nur die RAWs importieren oder beide einzeln.
- **XMP/AAE:** Mitgewählte Begleitdateien (`IMG_1.xmp`, `IMG_1.CR2.xmp`, `IMG_1.AAE`, `IMG_O1.AAE`) gehören
  zum Foto gleichen Namens im selben Ordner – bei RAW+JPEG zum RAW. Beides einzeln abwählbar:
  „XMP-Metadaten übernehmen“ (Bewertung, Stichwörter, Beschreibung, Ort – bei RAW+JPEG auch aufs JPEG)
  und „Entwicklung als Voreinstellung übernehmen“ (wie bei *Originale zuordnen*, mit Abzeichen).
- **Album:** ein neuer Name legt es an, ein vorhandener ergänzt es (mit Vorschlägen beim Tippen);
  ins Album kommen die Fotos oben im Stapel.
- **Ein Album je Unterordner:** Bei einem gewählten oder ins Fenster gezogenen Ordner lässt sich unter
  „Alben“ statt eines Albums für alle „Ein Album je Unterordner“ wählen – wie bei „Originale zuordnen“:
  jeder Ordner ohne Unterordner wird mit Haken und änderbarem Namen gelistet (vorhandene Alben werden
  erkannt, gleicher Name = ein Album); Ordner mit Unterordnern und einzeln gewählte Dateien bekommen keins.
- **Fortsetzbar:** Die Dateien gehen in Stücken von 8 MB an Darkroom (Ordner `uploads` im
  Datenverzeichnis) und von dort nach Immich. Bricht die Verbindung ab, wartet der Import und macht
  weiter; wurde die Seite geschlossen, dieselben Dateien wieder wählen – es geht an der Stelle
  weiter, schon Importiertes wird übersprungen (Immich legt ohnehin nichts doppelt an). Liegt ein
  Reverse-Proxy davor, der kleinere Anfragen verlangt (nginx: 1 MB), werden die Stücke von selbst
  kleiner.
- Während des Imports bleibt der Bildschirm an; Darkroom muss geöffnet bleiben (Browser laden im
  Hintergrund nicht zuverlässig). Das Fenster lässt sich schließen – oben zeigt „⇪ Import … %“ den
  Fortschritt und öffnet es wieder; ein App-Update wartet, bis der Import fertig ist.
- Danach: Übersicht (neu, schon vorhanden, Fehler), „Bearbeiten“ öffnet das erste Foto im Editor
  (der Filmstreifen zeigt die übrigen), „Album öffnen“.
- Als Aufnahmezeit nimmt Immich die EXIF-Zeit; fehlt sie, die Dateizeit.

API: `POST /api/upload/start`, `PUT /api/upload/{key}?offset=…`, `POST /api/upload/{key}/finish`,
`POST /api/upload/album`.

Direkt nach dem Import hat Immich noch keine Miniaturansichten. Bis dahin zeigt Darkroom einen ruhigen Platzhalter
und blendet das Bild ein, sobald es da ist – ohne Neuladen, auch in der Einzelansicht.

## Falsche RAWs (z. B. aus iCloud)

Apple Fotos / iCloud exportiert in Apple Fotos bearbeitete RAW-Fotos als fertiges Bild – aber unter
dem Namen der Kameradatei: `IMG_8853.CR3` ist dann in Wahrheit ein JPEG (oder HEIC). Immich
übernimmt die Endung und hält die Datei für ein RAW.

**Erkennung am Inhalt:** Darkroom liest die ersten 64 Bytes einer RAW-benannten Datei (Byte-Bereich,
nicht die ganze Datei) und erkennt daran JPEG, HEIC/AVIF, PNG und WebP. Solche Dateien
- werden im Editor wie ein JPEG bearbeitet (JPEG-Standardwerte, Automatik mit JPEG-Dämpfung, kein
  „RAW wird entwickelt“); neben den Aufnahmedaten steht „JPEG, kein RAW“,
- bekommen in der Übersicht kein RAW-Abzeichen und fallen aus dem Filter „RAW“ heraus,
- heißen in der Info-Leiste „JPEG (als .CR3 gespeichert)“.

Geprüft wird beim Öffnen und im Hintergrund für jede Übersichtsseite; das Ergebnis merkt sich
Darkroom (`/data/filekinds.json`).

**Werkzeuge → Falsche RAWs** durchsucht die ganze Bibliothek nach solchen Dateien und korrigiert
ausgewählte (oder alle): Dieselbe Datei wird mit der richtigen Endung (`IMG_8853.jpg`) neu
hochgeladen – keine Neuberechnung, die Bilddaten bleiben Byte für Byte gleich, Farbprofil und EXIF
bleiben erhalten. Weil Immich eine Datei mit gleicher Prüfsumme ablehnt (auch im Papierkorb),
vermerkt Darkroom den alten Namen in den XMP-Daten (`xmpMM:PreservedFileName`). Alben, Favorit,
Freigabe-Links, Stichwörter, Bewertung, Beschreibung, Standort, Sichtbarkeit, Stapel, Darkroom-Entwurf
und gespeicherte Versionen gehen auf die neue Datei über; die alte wandert in den Immich-Papierkorb.
Live-Fotos und Dateien aus externen Bibliotheken werden nur angezeigt. Gesichter erkennt Immich für
die neue Datei neu.

## Entrauschte DNGs umwandeln

**Werkzeuge → Entrauschte DNGs** speichert vorhandene DNGs aus dem KI-Entrauschen platzsparender: von unkomprimiert (so
schrieb Darkroom sie bis Dezember 2026) oder einer größeren Stufe in *Verlustfrei*, *Kompakt* oder *Klein* (Größen siehe
KI-Entrauschen). Es wird nicht neu entrauscht, nur anders gepackt. Umgekehrt geht es nicht, die Datei würde nur wachsen.
DNGs anderer Programme, HDR und Panorama bleiben unberührt.

Älteren DNGs fehlt das Vorschaubild, Immich zeigt vor allem Nachtaufnahmen deshalb stark überbelichtet. Beim Umwandeln kommt
es dazu. DNGs „ohne Vorschau“, die schon klein genug sind, stehen auch in der Liste; ihre Bilddaten bleiben unverändert.

Jede neue Datei wird erst mit der alten verglichen und übernimmt dann deren Platz: Alben, Favorit, Freigabe-Links, Stichwörter,
Bewertung, Beschreibung, Standort, Stapel, Entwurf und gespeicherte Versionen. Die alte wandert in den Immich-Papierkorb;
Platz wird erst frei, wenn dieser geleert ist. „Anhalten“ hört nach der laufenden Datei auf.

## Originale zuordnen (Kamera-RAWs aus einer Sicherung in den Stapel)

Liegen die Kamera-Originale (z. B. CR2/CR3) separat gesichert, während in Immich die Fotos aus
iCloud stecken, bringt **Werkzeuge → Originale zuordnen** sie zusammen: Jedes Original wird zu
„seinem“ Foto in Immich hochgeladen und mit ihm gestapelt.

Einrichtung: Den Sicherungsordner einmal in den Container einbinden, ruhig eine Ebene höher, z. B.
`/mnt/user/Fotos` → `/import` (Unraid-Vorlage: „Originals to import“, nur lesen). Im Werkzeug wählst
du dann über den Ordner-Knopf (📁) gezielt einen Unterordner, etwa `/Originale/2023` – durchsucht
wird er samt seiner Unterordnern; die Wahl bleibt gespeichert. Am Ordner ändert Darkroom nichts.
Anderer Pfad im Container: `IMPORT_DIR`.

Zuordnung (Aufnahmezeit aus den EXIF-Daten der Datei gegen die Aufnahmezeit in Immich, beide als
Ortszeit):
- **Sicher**: gleicher Dateiname (ohne Endung; `IMG_E8853` und `IMG_8853 (1)` zählen wie
  `IMG_8853`) und gleiche Aufnahmezeit (±2 s), die Kamera stimmt überein. Diese sind vorausgewählt.
- **Unsicher**: Der Name passt, die Zeit aber nicht – z. B. weil die Kamerazeit später korrigiert
  wurde (der Grund nennt die Abweichung). Oder Zeit und Kamera passen bei anderem Namen. Mit den
  Vorschaubildern nebeneinander prüfen und einzeln anhaken.
- **Ohne Partner** und **Schon in Immich** (gleicher Name und gleiche Größe) werden nur angezeigt.
- Darkrooms eigene Ergebnisse (`_edit`, HDR, Pano, Entrauscht) gelten nicht als Partner.
- **Bildvergleich** bei unsicheren: Das Vorschaubild des Originals (die im RAW eingebettete Vorschau)
  wird mit jedem in Frage kommenden Foto in Immich verglichen (kleine Graustufenfassung, jede Drehung –
  Bearbeitungen an Helligkeit und Farbe stören kaum). Ist genau eines praktisch gleich (ab 90 %), wird
  die Datei **sicher**, auch wenn die Zeit abweicht oder es mehrere gleichnamige gibt. Liegt dasselbe
  Foto mehrfach in Immich (doppelt hochgeladen), wird das zeitlich nächste gewählt und der Grund nennt
  das Duplikat. Unter 50 % steht „Bild weicht ab“ – vermutlich ein anderes Foto. Bleibt es unsicher,
  zeigt die Zeile alle Kandidaten mit ihrer Ähnlichkeit; ein Tipp wählt den Partner. Die Ergebnisse
  werden gemerkt, ein neuer Scan vergleicht nur neue Paare.
  Hat das Original eine **AAE-Datei** mit Zuschnitt, Spiegeln oder Drehen, wird seine Vorschau vorher
  genauso zugeschnitten und gespiegelt – das bearbeitete Foto in Immich zeigt ja nur diesen Ausschnitt.
  Ein schwacher Bildvergleich (unter 50 % oder kaum Unterschied zwischen den Kandidaten, typisch bei
  Dia-Scans) **überstimmt die Zeit nicht**: Dann bleibt das zeitlich passende Foto gewählt.
- **Zeitzone:** Weicht ein gleichnamiges Foto um volle Stunden ab, auf die Sekunde genau (bis 14 h –
  Kamerauhr in anderer Zeitzone oder Sommerzeit), wird es einem nur Minuten entfernten vorgezogen; ein
  Bildvergleich kann es nur mit einem praktisch gleichen Bild (ab 90 %) überstimmen. Solche Dateien
  lassen sich über den Grund „Zeit weicht um volle Stunden ab“ gesammelt anhaken und zuordnen.
- Gleicher Name, aber **andere Kamera** (Canon und iPhone zählen beide `IMG_0001` …) ist ein anderes
  Foto und kein Partner; die Datei landet unter „Ohne Partner“ mit diesem Grund.
- **Grund** (Auswahl neben den Gruppen): zeigt nur Dateien mit einem bestimmten Grund, mit Anzahl –
  z. B. „Zeit weicht um volle Stunden ab (Zeitzone?)“, „Name passt, Zeit weicht ab“, „Zeit und Kamera
  passen, Name anders“, „Keine Aufnahmezeit lesbar“. „Alle auswählen“ gilt dann nur für die gefilterten.
- **Kandidaten** (mehrere Fotos / ein Foto) und **Ähnlichkeit ab / unter** *X* % (Schieberegler, aus
  dem Bildvergleich) filtern weiter, z. B. alle Unsicheren mit mehreren Kandidaten ab 80 % zum
  gemeinsamen Anhaken.
- **Ordner** (aufklappbar über der Liste): je Ordner die Zahl der Dateien und wie viele sicher, unsicher,
  ohne Partner oder schon in Immich sind, mit Balken. Ordner mit mindestens 3 Dateien, die zu 80 % ohne
  Partner sind, stehen oben und sind als „nie hochgeladen?“ markiert – dort fehlen die Fotos wohl ganz
  in Immich. Ein Klick auf einen Ordner zeigt nur dessen Dateien (Gruppen-Zähler inklusive), ein
  zweiter hebt den Filter auf.

**Album aus dem Ordner:** Ist der Sicherungsordner nach Alben sortiert, kannst du beim Zuordnen
„Zusätzlich in Album legen“ anhaken. Vorgeschlagen wird der Name des gewählten Ordners, vorhandene
Alben werden zur Auswahl angeboten (Groß-/Kleinschreibung egal). Gibt es das Album schon, kommen die
Fotos dazu, sonst wird es angelegt. Ins Album kommen die zugeordneten Immich-Fotos (oben im Stapel) –
nicht die Originale darunter, siehe „Stapel und Alben“.

**Ein Album je Unterordner:** Im Bestätigungsdialog gibt es unter „Album“ die Wahl *Keins*, *Alle in
ein Album* oder *Ein Album je Unterordner*. Bei Letzterem listet der Dialog jeden Ordner, der Fotos der
Auswahl enthält und selbst **keine Unterordner** hat, mit Haken und änderbarem Namen (vorgeschlagen:
der Ordnername; vorhandene Alben werden erkannt, gleicher Name = ein Album). Ein Ordner mit
Unterordnern wird nie zum Album – z. B. `2025/` mit `2025/Hochzeit/` und `2025/Party/` ergibt die Alben
„Hochzeit“ und „Party“, die Fotos direkt in `2025/` kommen in kein Album. Wie beim einzelnen Album
landet jeweils das Foto oben im Stapel im Album.

Neben jedem Albumnamen zeigt ein Abzeichen, was passiert – beim Zuordnen wie beim normalen Import:
**✓ Vorhanden · 123 Fotos** (grün, die Fotos kommen ins bestehende Album; Groß-/Kleinschreibung egal),
**＋ Neu – wird angelegt** (blau), *Name fehlt* (rot) oder *kein Album*; das Eingabefeld ist passend
eingefärbt, und darüber steht die Summe („3 Alben: 2 vorhanden, 1 neu“; gleicher Name = ein Album).

Beim Zuordnen bleibt das Foto aus Immich oben im Stapel (die Zeitachse sieht aus wie vorher), ein
bestehender Stapel wird erweitert. Das Original übernimmt Favorit, Stichwörter und
Sichtbarkeit (Archiv, gesperrt); die Alben behält das Foto oben im Stapel. Gelesene Aufnahmedaten merkt sich Darkroom
(`/data/import-exif.json`), ein erneuter Scan liest nur neue oder geänderte Dateien.

**Voreinstellungen neu einlesen:** übersetzt die XMP/AAE-Dateien schon zugeordneter Originale (mit
Abzeichen) erneut und ersetzt ihre Voreinstellung – etwa nach einer Korrektur in Darkroom (Dezember 2026:
ein eigener Weißabgleich aus XMP wurde vorher nicht übernommen). Gefunden werden die Dateien über Name
und Größe in den bereits durchsuchten Ordnern des Import-Ordners; Originale mit gespeicherter Version
bleiben unberührt. Die Meldung sagt, wie viele sich geändert haben und was.

**Große Vorschau:** Mit der Maus über einer Miniatur (Original, Immich-Foto, Kandidat) erscheint
sie groß daneben, mit Name bzw. Ähnlichkeit; am Handy die Miniatur gedrückt halten.

**Ohne Zuordnung importieren:** Dateien ohne Partner und unsichere, die du nicht zuordnen willst,
lassen sich auswählen und mit „N ohne Zuordnung importieren“ (neben „zuordnen“) als eigene Fotos
hochladen – ohne Stapel mit einem Immich-Foto. Im Dialog ist „Ein Album je Unterordner“ vorgewählt
(Name änderbar, einzelne Ordner abwählbar, oder „Keins“ / „Alle in ein Album“). Liegen RAW und
JPEG/HEIC mit gleichem Namen im selben Ordner, werden sie gestapelt, das JPEG oben. XMP- und
AAE-Dateien gelten wie beim Zuordnen.

**XMP-Begleitdateien:** Liegt neben der RAW eine XMP-Datei mit gleichem Namen (`IMG_5089.xmp` oder
`IMG_5089.CR2.xmp`, wie sie RAW-Konverter schreiben), zeigt die Liste, was sie mitbringt
(z. B. „XMP: Zuschnitt, Regler, ★★★★, 2 Stichwörter“). Beim Zuordnen, jeweils abschaltbar:
- **Metadaten:** Die XMP wird als Sidecar mit hochgeladen (Immich liest daraus u. a. GPS).
  Bewertung, Beschreibung und Stichwörter (hierarchische als `Orte/Italien`) setzt Darkroom am
  Original und am Foto oben im Stapel – dort ohne vorhandene Bewertung/Beschreibung zu überschreiben.
- **Entwicklung als Voreinstellung:** Die Entwicklungseinstellungen werden in Darkroom-Regler
  übersetzt und als *Voreinstellung* am Original gespeichert (Immich-Metadaten). Das ist kein Entwurf:
  Die Übersicht zeigt am Stapel nur ein kleines **XMP**-Abzeichen, nichts unter „Entwürfe“. Öffnest du
  das Original im Editor, startet es mit diesen Einstellungen (Hinweis „XMP-Voreinstellungen“);
  erst eine Änderung wird ein Entwurf, „Änderungen verwerfen“ führt zurück zur Voreinstellung,
  „Zurücksetzen“ auf Standard. Mit dem ersten Speichern einer Version verschwindet das Abzeichen.
  Exakt übernommen werden Zuschnitt, Drehung und Ausrichten; Belichtung, Kontrast, Lichter/Tiefen,
  Weiß/Schwarz, Textur, Klarheit, Dunst, Dynamik, Sättigung, Farbmischer (HSL, gleiche 8 Farben),
  Color Grading, Gradationskurve, Schärfen, Rauschreduzierung, Vignette, Körnung und
  Objektivkorrektur entsprechen sich, sehen wegen anderer Rechenwege aber nicht pixelgleich aus. Ein
  eigener Weißabgleich wird über die Aufnahme-Farbtemperatur der Kamera umgerechnet. KI-Masken
  für **Motiv, Hintergrund und Himmel** werden mit Darkrooms eigenen KI-Masken nachgebaut
  (Hintergrund = umgekehrtes Motiv), mit ihren Reglern und ihrer Stärke; eine Gradationskurve der
  Maske wird als Belichtung und Weiß angenähert. Die Maskenbilder selbst (in der `.acr`-Datei neben
  der XMP) werden nicht gelesen. Andere Masken (Verlauf, Pinsel, Farbbereich …) und
  Bereichsreparaturen werden nicht übernommen; der Hinweis nennt, wie viele es sind.

**AAE-Dateien (Apple Fotos):** Ein Export aus Apple Fotos (z. B. mit `osxphotos … --export-aae`)
legt Bearbeitungen aus Fotos, iPhoto oder Aperture als `IMG_1234.AAE` (manchmal `IMG_O1234.AAE`)
neben das Original. Die Liste zeigt, was drinsteckt („AAE: Zuschnitt, Filter „Schwarz“, Licht“), und
„Entwicklung als Voreinstellung übernehmen“ macht daraus die Voreinstellung des Originals – wie bei
XMP, mit Abzeichen **AAE** (beides vorhanden: **XMP+AAE**, die AAE-Werte gehen dann vor). Zuschnitt,
Drehung, Spiegeln und Ausrichten werden geometrisch übernommen (auch aus iPhoto/Aperture, wo der
Zuschnitt im ungedrehten Sensorbild steht und die Ausrichtung samt Spiegelung in den Metadaten); Licht, Farbe, Schwarz-Weiß, Weißabgleich,
Vignette, Definition, Schärfen, **Selektive Farbe** (auf die HSL-Bänder um den gewählten Farbton – z. B.
Haut entsättigt, Rosa bleibt) und die Filter (Lebendig, Dramatisch, Mono, Silberton, Schwarz …)
bzw. Belichtung, Kontrast, Sättigung, Lichter/Schatten, Weißabgleich und Kantenschärfe aus
iPhoto/Aperture nur angenähert, da Apple anders rechnet (der Weißabgleich aus iPhoto/Aperture ist an
einem Foto samt seinem Export aus Fotos abgeglichen). Die **Tonwerte** aus iPhoto/Aperture (Schwarz,
Tiefen, Mitten, Lichter, Weiß – gesamt und je Farbkanal) werden zur Gradationskurve; automatische
Tonwerte, die keine Zahlen in der AAE hinterlassen, nennt der Hinweis. Retuschen, rote Augen, Porträt-/Tiefeneffekte und Markierungen werden nicht
übernommen; der Hinweis nennt sie. Die Kennzeichen, welches Original Voreinstellungen hat, liegen
in `/data/start_presets.json` (früher fälschlich in `presets.json` bei den Editor-Vorgaben; sie
werden beim Start herausgelöst).

Tipp: Falsche RAWs aus iCloud (siehe oben) vorher korrigieren – sonst heißen Foto und Original beide
`IMG_8853.CR3`.

## Stapel und Alben

Immich faltet Stapel nur in der Zeitachse zusammen; in einem Album erscheint jedes Foto des Stapels
einzeln (jedes mit Stapel-Abzeichen). Darkroom legt deshalb nur das **oberste Foto** eines Stapels in
Alben: Wird gestapelt (Version speichern, Originale zuordnen, Zusammenfügen, Entrauschen …), wandern
die Album-Zugehörigkeiten der Fotos darunter auf das oberste. Wird die oberste Version gelöscht,
bekommt das neue oberste Foto ihre Alben – bei zugeordneten Originalen wieder das Immich-Foto, das
vorher oben lag. Eigenständig (ungestapelt) gespeicherte Versionen kommen wie bisher selbst in die Alben.

Ältere Alben räumt **Werkzeuge → Stapel in Alben** auf: „Alben prüfen“ listet Alben mit Fotos
unterhalb eines Stapels, „Aufräumen“ nimmt diese heraus und legt das oberste Foto hinein, falls es
fehlt. Gelöscht wird nichts. Dafür braucht der API-Schlüssel `albumAsset.delete`.

## Doppelte Fotos finden

**Werkzeuge → Doppelte Fotos** findet dieselbe Aufnahme, die als verschiedene Dateien in der
Bibliothek liegt: Kamera-Original und eine von einem anderen Programm neu gespeicherte Kopie, eine verkleinerte
Fassung, eine mit einem Rettungsprogramm wiederhergestellte Datei. Immich selbst lehnt beim Hochladen nur
Dateien ab, die Byte für Byte gleich sind.

- **Gesucht** wird nach gleicher Aufnahmezeit auf die Sekunde – oder um ganze Stunden versetzt bei gleicher Kamera
  (Zeitzone). Die Vorschaubilder dieser Fotos werden miteinander verglichen; die Immich-KI braucht es nicht.
  Kopien ganz ohne oder mit anderer Aufnahmezeit (etwa aus Messengern) findet das Werkzeug nicht; haben
  mehr als 60 Fotos genau dieselbe Zeit, werden sie ausgelassen (die Zeit stimmt dann nicht).
- **Sicher**: überall gleich, vorausgewählt. **Prüfen**: sehr ähnlich, aber nicht genau gleich (Serienbild,
  Ausschnitt, bearbeitet, gedreht), fortlaufend nummeriert, mit anderer Uhrzeit, oder die schlechtere Datei ist gesperrt (siehe unten) – hier ist
  nichts angehakt.
- **Eingrenzen:** Die Auswahl „Alle Gründe“ zeigt nur Paare mit einem bestimmten Grund – bei „Sicher“ z. B. fehlende
  Kameradaten, kleinere Auflösung oder stärker komprimiert, bei „Prüfen“ gleicher Dateiname, fast gleich, andere
  Uhrzeit, Ausschnitt, gedreht, Serienbild. **Alle auswählen** und **Keine auswählen** gelten für die Paare, die der
  Filter gerade zeigt; aufgeräumt wird alles Angehakte, die Rückfrage nennt Paare außerhalb des Filters.
- **Was bleibt**, schlägt Darkroom vor: höhere Auflösung, Live-Foto, HEIC vor JPEG vor Umwandlungen (PNG, TIFF),
  vollständige Kameradaten (Herstellernotizen), feinere Komprimierung, größere Datei. Ein Klick auf ein
  anderes Foto ändert die Wahl. **Keine Duplikate** merkt sich die Fotos, sie werden nicht mehr vorgeschlagen.
- **Aufräumen:** Das bleibende Foto bekommt Alben, Freigaben und Stichwörter der Kopie und – wo es selbst nichts
  hat – Favorit, Bewertung, Beschreibung und Ort. Erst wenn die Alben nachweislich übernommen sind, kommt die Kopie
  in den Immich-Papierkorb.
- **Tausch im Stapel:** Liegt die schlechtere Datei in einem Stapel (z. B. mit dem RAW) und die bessere einzeln,
  nimmt die bessere deren Platz im Stapel ein – obenauf, wenn die alte obenauf lag. Solche Paare stehen unter
  „Prüfen“ (Grund „Bessere Datei gehört in den Stapel“). Wird die alte Datei aus dem Papierkorb wiederhergestellt,
  liegt sie wieder in diesem Stapel.
- Nie gelöscht werden Fotos mit gespeicherten Darkroom-Versionen oder Entwürfen, aus externen Bibliotheken
  und – wenn beide in verschiedenen Stapeln liegen – aus Stapeln. RAW und JPEG derselben Aufnahme gelten nicht als doppelt.

Ergebnisse stehen in `/data/duplicates.json`; ein neuer Durchlauf vergleicht nur neue Fotos.
API: `GET /api/duplicates`, `POST /api/duplicates/scan`, `/stop`, `/ignore` (`{ids}`), `/fix` (`{groups: [{keep, trash: [ids]}]}`).

## Fotos finden, die in einem Album fehlen

**Werkzeuge → Nicht im Album** findet Fotos und Videos, die mitten in einer Reihe von Fotos eines Albums
aufgenommen wurden, selbst aber nicht in diesem Album sind. Je Lücke stehen die Nachbarn aus dem Album und
dazwischen die fehlenden Fotos.

- **Wahrscheinlich**: höchstens 3 fehlende Fotos am Stück, höchstens 3 Stunden zwischen den Nachbarn, davor und
  danach fast alles im Album, gleiche Kamera, noch in keinem anderen Album. **Prüfen**: bis 10 Fotos am Stück und
  bis 24 Stunden, andere Kamera, ohne Kameradaten (Screenshots), schon in einem anderen Album, gleicher Name wie ein
  Foto im Album oder ein Album, das dort nur eine Auswahl enthält. Beides lässt sich nach Album eingrenzen, „Prüfen“
  auch nach Grund.
- Markiert ist anfangs nichts: Ein absichtlich weggelassenes Foto sieht genauso aus wie ein vergessenes. Fotos antippen
  und **hinzufügen**, einzeln oder gesammelt; **Rückgängig** in der Meldung nimmt genau diese wieder heraus.
- **Gehört nicht hinein** merkt sich die Fotos dieser Lücke.
- **Alben ausblenden** (über der Liste, mit Suchfeld) oder **Album ausblenden** an einer Lücke blendet alle Vorschläge
  zu einem Album aus, z. B. zu einem „Best of“ – auch bei jeder weiteren Suche. Ein Klick auf den Namen blendet es
  wieder ein, ohne neue Suche.
- Nicht geprüft werden archivierte und abgelehnte Fotos, Fotos anderer Benutzer, Alben mit weniger als 4 Fotos und
  Alben, die du nur ansehen darfst. Ein Stapel zählt als ein Foto.

Ergebnisse stehen in `/data/albumgaps.json`. API: `GET /api/gaps`, `POST /api/gaps/scan`, `/stop`,
`/add` (`{groups: [{album, ids}]}`), `/undo`, `/ignore` (`{album, ids}`), `/skip` (`{album, name, on}`).

## Falsch gedrehte Fotos finden

**Werkzeuge → Falsch gedreht** sucht Fotos, die nicht richtig herum stehen – typisch bei älteren
Kameras ohne Lagesensor (Hochformat liegt auf der Seite), bei Scans oder von Hand falsch gedrehten
Bildern. Dafür braucht es die Immich-KI (*Einstellungen → KI*, wie bei der KI-Automatik):

- Jedes Vorschaubild wird in vier Drehungen (0°, 90°, 180°, 270°) an Immichs CLIP-Modell geschickt.
  Die Drehung, die am ehesten wie ein normales Foto von etwas aussieht und am wenigsten wie
  „ein Foto, das auf der Seite liegt / auf dem Kopf steht“, ist ein Kandidat.
- CLIP allein rät bei dunklen Party- oder Gruppenfotos oft falsch. Deshalb prüft Darkroom jeden
  Kandidaten zusätzlich mit Immichs **Gesichtserkennung** an einer größeren Vorschau in allen vier
  Drehungen: Gesichter werden nur aufrecht gefunden, und die Augen müssen über dem Mund liegen.
  Sobald Gesichter da sind, entscheiden sie (in der Liste steht dann „Gesichter: …“). Ohne Gesichter
  wird nur ein sehr deutliches CLIP-Ergebnis vorgeschlagen.
- **Sicher**: deutlich eindeutig, wird vorausgewählt. **Prüfen**: eher gedreht, bitte anhand der
  gedrehten Vorschau entscheiden. Je Foto lässt sich die Drehung ändern; **so lassen** merkt sich das
  Foto, es wird nicht mehr vorgeschlagen.
- Prüfen lässt sich die ganze Bibliothek oder ein Album. Ergebnisse werden gemerkt
  (`/data/rotation.json`), ein neuer Durchlauf prüft nur neue Fotos (und holt bei früheren Kandidaten die Gesichtsprüfung nach). Grob vier KI-Aufrufe je Foto, bei Kandidaten vier mehr –
  bei großen Bibliotheken dauert der erste Durchlauf eine Weile, Anhalten geht jederzeit.
- **Drehen** ist verlustfrei wie „Original ersetzen“ nach reinem Drehen: Nur die Drehangabe der Datei
  ändert sich (JPEG, TIFF, DNG; braucht exiftool, im Image enthalten). Die neue Datei übernimmt Alben,
  Favorit, Freigaben, Stichwörter, Bewertung, Beschreibung, Ort und Stapel; die alte kommt in den
  Immich-Papierkorb. Fotos mit gespeicherten Versionen werden übersprungen. RAW und HEIC bitte im
  Editor drehen und als Version speichern.

Die Erkennung ist eine Schätzung – bei Motiven ohne klares Oben (Texturen, Nahaufnahmen, Luftbilder)
kann sie danebenliegen, deshalb immer die Vorschau ansehen.

API: `GET /api/rotation`, `POST /api/rotation/scan` (`{album}`), `POST /api/rotation/stop`,
`POST /api/rotation/mark` (`{id, rot}`), `POST /api/rotation/fix` (`{items: [{id, rot}]}`, `rot` =
Vierteldrehungen im Uhrzeigersinn).

## Installation auf Unraid

### 1. Image bauen lassen (einmalig)

Repository nach GitHub pushen. Der Workflow `.github/workflows/docker.yml` baut das Image automatisch
und legt es als `ghcr.io/schgucke87/darkroom-for-immich:latest` ab, dazu die Variante mit
GPU-Unterstützung fürs KI-Entrauschen als `:latest-cuda` (siehe „KI-Entrauschen“).
Unter dem früheren Namen `ghcr.io/schgucke87/immich-darkroom` wird dasselbe Image weiter
veröffentlicht, bestehende Installationen bekommen also weiter Updates. Umstellen ist trotzdem
empfohlen: im Container nur *Repository* auf `ghcr.io/schgucke87/darkroom-for-immich:latest`
(bzw. `:latest-cuda`) ändern – Daten-Ordner und Einstellungen bleiben, wie sie sind.
Ist das Repository privat, stelle das Paket in GitHub unter *Packages → Package settings* auf
„public“ oder hinterlege auf Unraid einen Registry-Login.

### 2. API-Key in Immich anlegen

Immich → Kontoeinstellungen → API-Schlüssel → Neuer Schlüssel. Nötige Rechte:
`asset.read`, `asset.view`, `asset.download`, `asset.upload`, `asset.update`, `asset.delete`,
`asset.copy`, `album.read`, `album.create`, `album.update` und `album.delete` (Alben umbenennen, löschen, zusammenführen), `albumUser.create`, `albumUser.update` und `albumUser.delete` (Alben teilen), `albumAsset.create`, `albumAsset.delete`, `stack.read`, `stack.create`, `stack.delete`, `user.read` und für Stichwörter
`tag.read`, `tag.create`, `tag.asset`; für die *KI-Automatik* `face.read` (Gesichter) und optional
`systemConfig.read` (damit Darkroom das CLIP-Modell aus den Immich-Einstellungen liest; geht nur mit einem Admin-Konto)), optional `queue.read` (ältere Immich: `job.read`; Admin-Konto) für die Anzeige, woran Immich gerade arbeitet, und `queue.update` (Admin-Konto), wenn Darkroom Immichs Aufgaben anhalten soll.

### 3. Container anlegen

**Über Community Applications** (sobald die App dort freigegeben ist): *Apps* → nach
„Darkroom for Immich“ suchen → *Install*. Die Beschreibungen im Template sind auf Englisch,
die App selbst ist auf Deutsch.

**Von Hand:** Lege `unraid/darkroom-for-immich.xml` unter `/boot/config/plugins/dockerMan/templates-user/my-darkroom-for-immich.xml`
ab (das Template zeigt bereits auf `ghcr.io/schgucke87/darkroom-for-immich:latest`).
Danach: *Docker → Add Container → Template: darkroom-for-immich*.

| Variable | Bedeutung |
|---|---|
| `IMMICH_URL` | Wie der Container Immich erreicht, z. B. `http://192.168.1.10:2283` |
| `IMMICH_API_KEY` | API-Schlüssel aus Schritt 2 |
| `IMMICH_PUBLIC_URL` | optional, für „In Immich öffnen“-Links |
| `APP_USERNAME` | Benutzername für die Anmeldeseite (empfohlen; Groß-/Kleinschreibung egal) |
| `DAWARICH_URL` | optional: Dawarich-Server für Geotagging, z. B. `http://192.168.1.10:3000` |
| `DAWARICH_API_KEY` | API-Key aus Dawarich (Konto/Einstellungen) |
| `APP_PASSWORD` | Passwort für die Anmeldeseite. **Dringend empfohlen**, denn wer die App erreicht, kann mit deinem API-Key arbeiten. Ohne Passwort ist die App offen. |
| `SESSION_DAYS` | wie lange „Angemeldet bleiben“ gilt (Standard 30, höchstens 400 Tage – mehr speichern Browser nicht) |
| `PROXY_SIZE` | größte erlaubte lange Kante der Live-Vorschau (Standard 2048; die Größe wählst du in ⚙ Einstellungen) |
| `CACHE_MB` | Platz für zwischengespeicherte Originale in `/data` |
| `PROXY_CACHE_MB` | Platz für fertige Vorschauen in `/data/proxies` (Standard 1500, je 3–12 MB) |
| `MEM_IMAGES` | Anzahl entwickelter Bilder im RAM (Standard 2, höchstens 6; je etwa 13 Byte pro Pixel: 24 MP ≈ 0,3 GB, 32 MP ≈ 0,42 GB). Lässt sich auch unter Einstellungen → „Arbeitsspeicher (Server)“ ändern; der Wert dort (gespeichert in `DATA_DIR/server_settings.json`) hat Vorrang |
| `CSP` | eigene Content-Security-Policy statt der eingebauten (`off`: keine) – nur für veränderte Versionen nötig |
| `PUSH_CONTACT` | Kontakt, den die Push-Dienste bei Benachrichtigungen verlangen: `mailto:…` oder `https://deine-domain` (Standard: eine neutrale Angabe, keine persönliche Adresse) |
| `AUTO_WORKERS` | wie viele Fotos „Auto verbessern“ (Auswahl) gleichzeitig bearbeitet (Standard: halb so viele wie CPU-Kerne, höchstens 8; die KI-Masken laufen trotzdem nacheinander) |
| `DENOISE_DEVICE` | Startwert fürs KI-Entrauschen: `auto` (Grafikkarte, wenn vorhanden) oder `cpu` – danach in ⚙ Einstellungen → KI-Berechnung |
| `HELPER_KEY` | Schlüssel des Rechen-Helfers (leer = der in den Einstellungen eingetragene) |
| `DENOISE_GPU_MB` | Obergrenze des Grafikspeichers fürs KI-Entrauschen (Standard 1500) |
| `AI_GPU_MB` | Obergrenze des Grafikspeichers für Tiefenerkennung und Retusche (Standard wie `DENOISE_GPU_MB`) |
| `IMMICH_ML_URL` | Adresse von Immichs Dienst für maschinelles Lernen (z. B. `http://192.168.1.20:3003`) für das Profil *KI-Automatik*; auch in den Einstellungen änderbar |
| `IMMICH_ML_MODEL` | CLIP-Modell für die Erkennung, falls Darkroom es nicht aus den Immich-Einstellungen lesen darf (Standard `ViT-B-32__openai`; das Modell eintragen, das Immich nutzt) |
| `AI_GPU_KEEP` | Sekunden, nach denen unbenutzte KI-Modelle den Grafikspeicher verlassen: 15, 60 (Standard), 300 oder 0 = behalten; in den Einstellungen änderbar |
| `SOURCE_URL` | Link „Quellcode“ in den Einstellungen (Standard: dieses Repository) – wer eine veränderte Fassung für andere betreibt, trägt hier sein eigenes Repository ein (AGPL-3.0, Abschnitt 13) |
| `NVIDIA_VISIBLE_DEVICES` | nur `:latest-cuda`: GPU-ID oder `all` (zusätzlich `--runtime=nvidia`) |

Alternativ mit Docker Compose: siehe `docker-compose.yml`.

### In Community Applications veröffentlichen (für Maintainer)

Das Repository ist so aufgebaut, wie es [ca.unraid.net](https://ca.unraid.net/submit/help) verlangt:
öffentlich, `LICENSE` (AGPL-3.0) und `ca_profile.xml` im Hauptordner, ein Template pro App
(`unraid/darkroom-for-immich.xml` mit `Repository`, `Support`, `Project`, `TemplateURL`, `Icon`).

1. Optional, aber üblich: im Unraid-Forum (Bereich *Docker Containers*) einen Support-Thread anlegen
   und dessen Link als `<Support>` im Template und als `<Forum>` in `ca_profile.xml` eintragen.
   Bis dahin zeigt `<Support>` auf die GitHub-Issues.
2. Auf [ca.unraid.net/submit/new](https://ca.unraid.net/submit/new) mit dem Unraid-Konto anmelden,
   dieses Repository eintragen, *Validate* und *Scan* ausführen und zur Prüfung einreichen.
3. Nach der Freigabe kann es bis zu 48 Stunden dauern, bis die App in *Apps* erscheint.
   Spätere Änderungen am Template übernimmt Community Applications von selbst.

## Anmeldung und Zugriff übers Internet

Ist `APP_PASSWORD` gesetzt, zeigt die App eine Anmeldeseite; mit `APP_USERNAME` fragt sie
zusätzlich nach dem Benutzernamen (empfohlen – ein Angreifer muss dann beides erraten, und die
Fehlermeldung verrät nicht, welches falsch war). Die Anmeldung wird in einem
signierten Cookie gespeichert: mit „Angemeldet bleiben“ für `SESSION_DAYS` Tage, sonst bis
zum Schließen des Browsers (höchstens 12 Stunden). „Abmelden“ steht oben rechts.

- Das Cookie ist `HttpOnly` und `SameSite=Lax`. Hinter einem HTTPS-Proxy, der
  `X-Forwarded-Proto: https` setzt (Nginx Proxy Manager, SWAG, Traefik), ist es außerdem `Secure`.
- Nach 5 Fehlversuchen von derselben Adresse (bzw. 30 insgesamt) ist die Anmeldung 15 Minuten gesperrt.
- Ein neues `APP_PASSWORD` oder ein neuer `APP_USERNAME` meldet alle Geräte ab. Der Signaturschlüssel liegt in `/data/session.key`.
- Übers Internet **nur mit HTTPS** freigeben. Noch sicherer: VPN (Tailscale/WireGuard) oder eine
  zusätzliche Anmeldung am Proxy (Authelia/Authentik mit Zwei-Faktor).
- Jede Antwort trägt Schutz-Header für den Browser: eine **Content-Security-Policy** (Skripte nur
  von Darkroom selbst, Bilder zusätzlich von den OpenStreetMap-Kacheln der Standortkarte, kein
  Einbetten in fremde Seiten), `X-Frame-Options: DENY` gegen Clickjacking, `X-Content-Type-Options:
  nosniff`, `Referrer-Policy`, `Permissions-Policy` (keine Kamera/Mikrofon/Standort) und
  `Cross-Origin-Opener-Policy`. HSTS setzt am besten der Reverse-Proxy. Eine eigene Policy gibt
  `CSP` vor (`CSP=off`: keine).

## Tastenkürzel

| Taste | Funktion |
|---|---|
| `Strg+Z` / `Strg+Umschalt+Z` | Rückgängig / Wiederholen |
| `\` | Vorher/Nachher |
| `R` | Zuschneiden (Enter = übernehmen, Esc = abbrechen) |
| `W` | Weißabgleich-Pipette |
| `M` / `Q` | Masken / Reparieren |
| `O` | Maskenüberlagerung ein/aus |
| `[` / `]` | Pinsel- bzw. Reparaturgröße |
| `Entf` | Ausgewählte Maske / Stelle löschen |
| `J` | Clipping-Warnung |
| `F` | Filmstreifen ein/aus (Viewer und Editor) |
| `1`–`5`, `0`, `P`, `X`, `U` | Sterne, keine Sterne, Favorit, Ablehnen, zurücksetzen (auch in der Bibliothek) |
| `C` | Vergleichen (Bibliothek, 2–4 Fotos ausgewählt) |
| `Strg+Umschalt+E` | Exportieren / Herunterladen |
| `Strg+P` | Drucken (gezeigtes Foto, Editor-Stand oder Auswahl) |
| `D` | Im Viewer: das gezeigte Foto / die Version herunterladen |
| `Z` / Doppelklick | Einpassen ↔ 1:1 |
| `←` / `→` | Vorheriges / nächstes Foto |
| `Strg+S` | In Immich speichern |
| `Strg+Umschalt+S` | Als Duplikat speichern |
| `Strg+Umschalt+C / V` | Einstellungen kopieren / einfügen |
| `G` | Bibliothek |
| `I` | Foto-Infos ein/aus (Aufnahmedatum, Kamera, Objektiv, Belichtung, Größe, Ort, Version) |
| `Umschalt+I` | Alle EXIF-Daten |
| `E` / `Enter` | Ansicht → Bearbeiten |
| `Tab` | Editor: Seitenleisten aus-/einblenden |
| `Esc` | Ansicht → Bibliothek |
| `Leertaste` | Video abspielen / pausieren (Ansicht und Video-Editor) |
| `I` / `O` | Video-Editor: Start / Ende an der aktuellen Stelle |
| `←` / `→` | Video-Editor: ein Bild zurück / vor (mit `Umschalt` 5 s) |

Regler: **Doppelklick** setzt zurück, auf den Zahlenwert klicken für eine exakte Eingabe.

## Auf dem Handy / Tablet

Auf schmalen Bildschirmen (und Handys im Querformat) schaltet Darkroom automatisch auf eine
Touch-Ansicht im Stil mobiler Foto-Apps um:

- **Bild oben, Regler unten:** Eine Leiste am unteren Rand wählt den Bereich –
  Vorgaben (inkl. Verlauf, Kopieren/Einfügen), Zuschnitt, Auto, Licht, Farbe, Mischer (HSL),
  Grading, Effekte, Details, Kurve. Nochmal auf den aktiven Bereich tippen klappt die Regler
  weg (mehr Platz fürs Bild). Im Querformat stehen die Regler rechts.
- **Regler:** irgendwo auf der Zeile waagerecht wischen (senkrecht scrollt), **Doppeltippen**
  setzt zurück.
- **Bild:** zwei Finger zoomen, **Doppeltippen** wechselt Einpassen ↔ 1:1,
  **gedrückt halten** zeigt das Original (Vorher), seitlich **wischen** öffnet das
  vorige/nächste Foto.
- **Zuschnitt:** große Anfasser, „Fertig“ / „Abbrechen“ in der Leiste.
- Die Vorschau wird auf dem Handy mit 1280 px statt 2048 px geladen (deutlich schneller,
  weniger Daten). Gespeichert wird trotzdem in voller Auflösung.
Die Touch-Ansicht greift auch, wenn im Handy-Browser „Desktopversion“ eingeschaltet ist, und
auf Tablets im Hochformat. Ein iPad im Querformat bekommt die Desktop-Ansicht; Gesten (Zoomen,
Halten für Vorher) gehen dort ebenfalls.

## Als App installieren und automatische Updates

Darkroom ist eine installierbare Web-App (Manifest + Service Worker). **Voraussetzung: Aufruf
über HTTPS**, also über deinen Reverse-Proxy (bei reinem `http://IP:8090` bieten Browser die
Installation nicht an).

- **Android (Chrome):** In der Bibliothek erscheint oben „App installieren“; alternativ
  Menü ⋮ → „App installieren“.
- **iPhone/iPad (Safari):** Teilen → „Zum Home-Bildschirm“ (der Knopf „App installieren“
  zeigt die Anleitung).

Die App startet dann mit eigenem Symbol und ohne Browserleiste; die Anmeldung bleibt erhalten.

**Updates kommen von selbst:** Sobald auf Unraid ein neues Image läuft, erkennt die App das
(beim Zurückkehren in die App und alle 5 Minuten) und lädt sich neu – sofort, wenn gerade nichts
bearbeitet wird. Mitten in einer Bearbeitung erscheint „Neue Version verfügbar“; aktualisiert wird
beim Tippen darauf, beim Verlassen des Editors oder wenn die App in den Hintergrund geht. Die
laufende Bearbeitung bleibt dabei als Entwurf erhalten. Die Programmdateien werden außerdem nie
veraltet aus dem Browser-Cache geladen.

Für automatische Updates des Containers selbst auf Unraid z. B. das Plugin
„CA Auto Update Applications“ verwenden.

## Logo und Farben

Logo und App-Symbole erzeugt `scripts/make_icons.py` (Blende mit Verlauf Indigo → Himmelblau auf
Navy). Die Farben stehen als CSS-Variablen oben in `static/css/app.css`.

## Architektur

```
Browser (WebGL2-Vorschau)  ⇄  FastAPI-Backend (Python)  ⇄  Immich-API
                               ├─ rawpy/LibRaw: RAW → linear Rec.2020 (float)
                               ├─ numpy/OpenCV: identische Pipeline in voller Auflösung
                               ├─ lensfun: Objektivprofile
                               ├─ OpenCV: HDR/Panorama (merge.py), Upright
                               ├─ onnxruntime (CPU/CUDA): KI-Entrauschen (denoise.py)
                               ├─ onnxruntime: Tiefenschätzung für die Objektivunschärfe (depth.py)
                               ├─ onnxruntime: Entfernen (LaMa), Himmel- und Motivmaske (retouch.py)
                               ├─ ffmpeg: Videos kürzen, drehen, zuschneiden, Farbe (video.py)
                               └─ exiftool: Metadaten übernehmen
```

Die Pipeline (`app/engine.py` und `static/js/shader.js`) arbeitet szenenlinear in Rec.2020:
Weißabgleich → Belichtung → lokale Tonwerte (Lichter/Tiefen/Klarheit/Struktur/Dunst auf
geblurrter Log-Luminanz) → Tone-Mapping (Filmkurve für RAW) → Farbe in Oklab (HSL, Dynamik,
Sättigung, Color Grading) → Kurven → Vignette → Körnung → sRGB.

RAW-Grundhelligkeit: LibRaw entwickelt mit überblendeten Lichtern (Zeichnung in ausgebrannten
Bereichen). Dabei skaliert LibRaw die Weißabgleich-Faktoren am größten statt am kleinsten Wert, was das
ganze Foto um max/min der Faktoren abdunkelt (bei Tageslicht etwa 1 EV). Darkroom gleicht das pro Foto
wieder aus; die Mitteltöne liegen wie bei normaler Entwicklung, die Lichter bleiben über Weiß erhalten
(„Lichter“ holt sie zurück). Dazu kommt eine feste Grundbelichtung von +1 EV: Die Mitteltöne liegen
dann etwa so hell wie im JPEG der Kamera (verglichen an Canon- und Nikon-RAWs). Der Weißabgleich „wie
aufgenommen“ ist bei RAWs um 6 Punkte Temperatur kühler eingestellt (`RAW_TEMP`), passend zu einem
Vergleich mit einem anderen RAW-Entwickler; der Kamera-Look wird vorher gemessen und hebt das nicht auf.

Speicher und Tempo: Das Speichern entwickelt in Streifen zu 128 Zeilen (`STRIP_ROWS`), mehrere
gleichzeitig – ein 32-MP-RAW braucht dabei etwa 1,2 GB zusätzlich statt vorher 3,4 GB, danach gibt
der Server den Speicher wieder frei. Die glatten Hilfsebenen (Struktur, Klarheit, Lichter/Tiefen)
bleiben in der Größe, in der sie berechnet werden (höchstens 2048 px bzw. halbe Größe), und
werden beim Entwickeln direkt dort abgetastet. Die Vorschau wird in Stücken parallel komprimiert
(ein gewöhnlicher gzip-Strom), der Median der Lichter/Tiefen-Ebene läuft über ein Sortiernetz,
JPEGs werden ohne Huffman-Optimierung geschrieben (etwa 2 % größer, dreimal schneller).
Wie viele entwickelte Fotos der Server bereithält, steht unter Einstellungen → „Arbeitsspeicher
(Server)“; dort steht auch, was gerade geladen ist und wie viel Speicher Darkroom insgesamt belegt.
Oben rechts zeigt eine kleine Anzeige CPU und RAM von Darkroom (CPU des Containers bezogen auf die
nutzbaren Kerne; beim Darüberfahren oder Antippen auch die Auslastung des ganzen Servers). Ausblenden
lässt sie sich unter Einstellungen → Bibliothek. Sie zeigt so viel, wie in die obere Leiste passt:
Balken mit Werten, sonst drei ineinanderliegende Ringe ohne Zahlen (außen CPU, dann RAM, innen GPU;
gelb ab 60 %, rot ab 85 %; Antippen zeigt die Werte), sonst nichts. Auf dem Handy stehen in Viewer und
Editor immer die Ringe, direkt neben dem Zurück-Pfeil. Wird die Leiste voll (etwa wenn „Verwerfen“
dazukommt), rücken erst die Knöpfe zusammen – auf dem Handy etwas schmalere Knöpfe, ein ausgegrautes
„Wiederholen“ und auf ganz schmalen Geräten „Vorher“ (dafür das Foto gedrückt halten) verschwinden; am
Rechner zuerst Beschriftungen und Dateiname, dann die Sterne, zuletzt „Einpassen“/„1:1“ –, sodass nichts
übereinanderliegt. Mit dem
CUDA-Image kommt **GPU** dazu: belegter Grafikspeicher der Karte (alle Programme, auch Immich), beim
Darüberfahren auch Auslastung und welche Darkroom-Modelle gerade auf der Karte liegen. Gelesen wird
das über NVML (`libnvidia-ml`), das die NVIDIA-Laufzeit in den Container einbindet; fehlt die Anzeige,
`NVIDIA_DRIVER_CAPABILITIES` auf `all` (oder `compute,utility`) setzen.

Reglerstärken (RAW): an einem Graukeil abgestimmt, sodass Schatten, Schwarz, Weiß und Kontrast bei ±100
ungefähr so weit greifen wie in gängigen RAW-Entwicklern (Werte in `TC` in `app/engine.py`, gleich in
`static/js/shader.js` und `static/js/recipe.js`). Kontrast dreht um das Mittelgrau und hebt die Lichter
so weit an, wie er die Schatten absenkt.
„Tiefen“ hellt vor allem die unteren Mitteltöne auf (etwa ein Gesicht im Schatten), die
tiefsten Schatten nur wenig – so bleibt das Bild satt und Rauschen in den Schwarztönen kommt
nicht hoch; es reicht bis knapp über das Mittelgrau. „Lichter“ greift erst ab dem Mittelgrau, so
bleiben sonnige Mitteltöne (Haut, helles Holz) hell, während Himmel und Spitzlichter zurückkommen.
Stärken und Bereiche sind an zwei Beispielfotos abgeglichen, deren XMP-Einstellungen und Export
aus einem anderen RAW-Entwickler vorlagen.

Lichter und Tiefen ohne Säume: Die Umgebungshelligkeit, nach der „Lichter“, „Tiefen“ und „Dunst
entf.“ wirken, ist kein einfacher Weichzeichner mehr, sondern kantenerhaltend (`tone_base` in
`app/engine.py`): Zuerst entfernt ein kleiner Median feine Strukturen (Äste, Linien, Schrift),
dann glättet ein geführter Filter innerhalb von Flächen, lässt aber Kanten ab etwa 0,6 EV stehen.
Ein Arm vor hellem Himmel wird so mit aufgehellt statt dunkel umrandet, und Äste behalten ihren
Kontrast. Der Browser bekommt diese Ebene in voller Vorschaugröße.
„Klarheit“ nutzt ebenfalls eine kantenerhaltende Umgebung (`clarity_base`, geführter Filter,
Kanten ab etwa 0,9 EV bleiben stehen); starke Klarheit, etwa in einer Himmelmaske, legt so keinen
hellen Saum mehr an Balken oder Äste vor dem Himmel.

Kamera-Look (RAW): Beim Öffnen eines RAWs wird aus dem eingebetteten JPEG der Kamera ein
Ausgangs-Look für genau dieses Foto berechnet (`app/look.py`): eine Tonkurve auf der Helligkeit
(je 1/32 der sortierten Helligkeiten von RAW und JPEG aufeinander abgebildet, daher ohne
pixelgenaue Deckung), eine Farbigkeitskurve über die Helligkeit sowie Farbton und Sättigung je
Farbbereich (aus deckungsgleichen Pixeln abseits von Kanten). Ausgebrannte Pixel bleiben außen vor;
ein Drittel der Pixel wird zurückgehalten, und der Look wird nur genommen, wenn er die Entwicklung
dort deutlich näher an das Kamera-JPEG bringt. Er wirkt nach der Tonwertkurve, alle Regler arbeiten
darauf. Umschaltbar unter Grundeinstellungen → Profil (Kamera / Neutral); neue DNGs aus „Entrauschen“
übernehmen ihn.

Vignette: wirkt auf die Anzeigewerte und quadratisch – −100 macht die Ecken schwarz, −58 dunkelt sie
um gut zwei Blenden ab; helle Bildteile werden etwas geschont. Beim XMP-Import werden Mittelpunkt und
weiche Kante auf Darkrooms Radius umgerechnet (abgeglichen an einem Export mit starker Vignette);
die Rundheit wird nicht übernommen.

## Tests

```bash
python tests/parity_prep.py BEISPIEL.CR2 /tmp/parity   # Referenz mit numpy
node tests/parity.mjs /tmp/parity                       # gleiche Rezepte per WebGL
python tests/parity_check.py /tmp/parity                # Vergleich
```

`tests/mock_immich.py` ist ein kleiner Immich-Ersatz (API v3.4; mit `MOCK_V4=1` wie v4.0) für End-to-End-Tests
(`tests/e2e.mjs` am Desktop, `tests/mobile.mjs` mit Handy-Emulation und Touch-Gesten,
`tests/versions.mjs` für Versionen/Duplikate, `tests/batch.mjs` für Entwürfe/Hintergrund-Speichern/Übertragen, `tests/autoprofiles.mjs` für die Verwaltung der Auto-Profile, `tests/contextmenu.mjs` für den Rechtsklick auf Fotos, `tests/batchauto.mjs` für „Auto verbessern“ in der Auswahl (auf dem Server, Aufgabenliste, Schilder auf den Fotos), `tests/denoiseauto.mjs` für Auto-Profile mit KI-Entrauschen vorher (Profil-Editor, Angebot im Editor, Auto verbessern; Mock mit `DENOISE_MODEL` wie `tests/denoise.mjs`), `tests/noise_level.py` für die Rauschmessung, `tests/autoserver.mjs` vergleicht die Server-Automatik mit dem Auto-Knopf im Browser (Regler, Masken, Fokus, Szenen-Profil; mit echten KI-Modellen am aussagekräftigsten), das Warteschlangen-Fenster und das Speichern nacheinander, `tests/touch.mjs` für Touch-Gesten im Desktop-Layout, `tests/geotag.mjs` mit `tests/mock_dawarich.py` für Geotagging, `tests/library.mjs` für Filter und
Alben, `tests/flags.mjs` für Bewertungen und Clipping, `tests/optics.mjs` für Objektiv/Transformieren,
`tests/local.mjs` für Masken und Reparieren, `tests/manage.mjs` für Vergleichen, Stichwörter und
Export, `tests/merge.mjs` für HDR/Panorama (Testmaterial aus `tests/make_merge_set.py`) und
`tests/denoise.mjs` fürs KI-Entrauschen – dafür reicht jedes ONNX-Modell mit Eingang N×3×256×256
in `DENOISE_MODEL`; `tests/denoise_highlights.py` prüft mit Ersatz-Netzen, dass helle Flächen keine Farbflecken bekommen; `tests/print.mjs` prüft das Drucken (Aufteilung, Seiten, PDF, Handy) und den Direkt-Download im Viewer; `tests/marks.mjs` prüft, dass Favorit, Sterne, Beschreibung und Stichwörter einer Version beim erneuten Speichern und Entrauschen bleiben; `tests/lensblur_soft.py` prüft, dass die Objektivunschärfe auch mit Klarheit, Lichter, Tiefen und Dunst weich bleibt; `tests/denoise_grain.py` prüft, was vom Rauschen übrig bleibt (ab Stärke 50 kein Farbrauschen, nur ein feines Helligkeitskorn, je stärker das Rauschen, desto kleiner der Anteil); `tests/denoise_fallback.py` prüft den Wechsel auf den Prozessor bei einem
GPU-Fehler (auch für Tiefe/Retusche und mit abgeschaltetem Rückfall), `tests/gpu_memory.py` das
Freigeben des Grafikspeichers (mit nachgeahmten CUDA-Sitzungen) und `tests/gpumeter.mjs` die
GPU-Anzeige (App mit `NVML_LIBRARY` auf eine aus `tests/fake_nvml.c` gebaute Bibliothek starten) – und `tests/timeline.mjs` für Zeitachse, Rückblick, Alben und Handy-Navigation, `tests/quick.mjs` fürs Bearbeiten mit der Immich-Vorschau, `tests/viewer.mjs` für Ansicht, Leisten ausblenden und EXIF, `tests/viewerversions.mjs` für den Versionswähler im Viewer, `tests/fold.mjs` für ein aufgeklapptes Falt-Handy (Stapel mit JPEG, RAW, KI-Entrauschung und Version: Auswahl, Löschen, Editor-Leiste), `tests/replaceorig.mjs` für „Original ersetzen“, `tests/fakeraw.mjs` für falsche RAWs (Erkennung, Werkzeug, Korrektur), `tests/filters.mjs` für alle Filter (auch mit Stapeln), `tests/tilesfollow.mjs` für Kacheln und Versionsauswahl nach Hintergrundaufgaben, `tests/helper.py`, `tests/helper_window.py` (Windows) und `tests/helperui.mjs` für den Rechen-Helfer (gleiches Bild, Ausfall, Pause, Schlüssel; Einstellungen, braucht `PYTHON`), `tests/dng_size.py` für die Größen der entrauschten DNGs und `tests/dngsize.mjs` für das Werkzeug zum Umwandeln (braucht `PYTHON` und exiftool), `tests/delorig.mjs` für „Originale löschen“ aus der Auswahl, `tests/deletephotos.mjs` für „Löschen…“ aus der Auswahl (mit Stapel und Versionen, Taste Entf), `tests/listview.mjs` für die Ansichtsknöpfe, die Listenansicht (Spalten, Sortieren, Vorschau, Auswahl) und den Dateigrößen-Filter (Mock mit `MOCK_BULK=600` starten), `tests/versionsoverview.mjs` für die Versionsübersicht der Auswahl, `tests/importorig.mjs` für „Originale zuordnen“ (braucht exiftool; Import-Ordner wie `IMPORT_DIR` der App), `tests/importxmp.mjs` für XMP-Begleitdateien beim Zuordnen, `tests/importaae.mjs` für Apple-AAE-Dateien beim Zuordnen, `tests/import_match.py` für die Wahl des Partners (Zeitzone vor Bildvergleich, AAE-Zuschnitt im Vergleich), `tests/aae_orient.py` für Drehen/Spiegeln, den Zuschnitt aus iPhoto/Aperture und die selektive Farbe, `tests/importsingle.mjs` für „ohne Zuordnung importieren“, `tests/sidecars.mjs` für XMP/AAE beim normalen Import und die XMP im Export, `tests/stackalbums.mjs` für Stapel in Alben (nur das oberste Foto; Werkzeug zum Aufräumen), `tests/duplicates.mjs` für „Doppelte Fotos“ (neu gespeicherte und kleinere Kopien, Serienbilder, Übernahme von Alben usw., gesperrte Fotos; braucht `PYTHON` mit OpenCV), `tests/albumgaps.mjs` für „Nicht im Album“ (Lücken, Gründe, Stapel, Hinzufügen, Rückgängig, Ausnahmen, Handy), `tests/rotation.mjs` für „Falsch gedreht“ (mit `tests/mock_ml.py`: Erkennung, Gesichtsprüfung, Auswahl, „so lassen“, verlustfrei drehen), `tests/backnav.mjs` dafür, dass Zurück aus dem Viewer immer in die Übersicht führt (auch nach Blättern, Editor, anderem Foto im Editor, Versionen, Neuladen, Direktlink), `tests/autopresets.mjs` für Auto-Profile, `tests/filmstrip.mjs` für den Filmstreifen (Mock mit `MOCK_BULK=300` starten), `tests/csp.mjs` für die Schutz-Header und dass die App unter ihrer Content-Security-Policy überall läuft, `tests/selbottom.mjs` dafür, dass am Handy beim Auswählen auch die letzte Reihe antippbar bleibt (Mock mit `MOCK_BULK=60`), `tests/albumremove.mjs` für „Aus Album entfernen…“ in der Auswahl, `tests/albumlist.mjs` für die Alben als Liste (Sortieren, Filtern, Umbenennen, Teilen, Zusammenführen, Löschen, fehlende Rechte, Handy), `tests/albumpane.mjs` für den Albenbereich neben den Fotos (Ziehen, Rückgängig, „Nur Fotos ohne Album“ mit Nachladen; Mock mit `MOCK_BULK=600`), `tests/fastswipe.mjs` für schnelles Wischen im Editor, während RAWs noch entwickelt werden (Mock mit `MOCK_BULK=40 MOCK_BULK_RAWS=40`), `tests/versioncompare.mjs` für „Vergleichen“ in der Versionsleiste, `tests/crash.py` für den Neustart nach einem Absturz und die Speicherbremse, `tests/resume.mjs` dafür, dass Aufträge nach einem Neustart weiterlaufen (`DATA_DIR` und `RESTART` = Befehl, der nur die App neu startet), `tests/push_notify.py` für Benachrichtigungen (Schlüssel, Verschlüsselung, Aufgaben-Beobachter), `tests/pushsettings.mjs` für die Einstellung je Gerät, `tests/stackfilter.mjs` dafür, dass Filter und Suche ganze Stapel finden (RAW unter einer Version), `tests/immichpause.py` für das Anhalten von Immichs Aufgaben (nur eigene, nach Fehler, Absturz und Ende wieder an), `tests/pausesettings.mjs` für die Einstellung dazu, `tests/autosteps.mjs` für „Auto verbessern“ in Schritten, `tests/eta.py` für die Restzeit, `tests/immichqueues.mjs` für die Anzeige von Immichs Warteschlangen am Verbindungspunkt (Immich 2.4+, ältere, ohne Admin-Key), `tests/srvmeter.mjs` für die Serveranzeige in der oberen Leiste (Ringe am Handy, Stufen nach Platz, nichts überlappt), `tests/backup.mjs` für die Sicherung (automatisch, Export, Import, Wiederherstellen, Aufräumen), `tests/thumbwait.mjs` für Fotos, zu denen Immich noch keine Miniaturansicht hat, `tests/upload.mjs` für den Import aus dem Browser (Ordner, RAW+JPEG-Stapel, Album, ein Album je Unterordner, Fortsetzen nach Abbruch und Neuladen, Proxy-Grenze, Ziehen und Ablegen, Handy), `tests/effects.mjs` für die Effekte (Überlagerungen, Überblenden; mit `tests/mock_ml.py`), `tests/smartauto.mjs` für die KI-Automatik (dazu `tests/mock_ml.py` als Immich-ML auf Port 3003 starten), `tests/autosky.mjs` für die KI-Masken der Automatik (Himmel, Motiv, Hintergrund) (braucht die Modelle wie `tests/airetouch.mjs`), `tests/original.mjs` für das Menü am Verwerfen-Button und den Clipping-Schalter, `tests/video.mjs` für Videos, Live-Fotos und den Video-Editor (Mock mit `MOCK_VIDEOS=1` starten, braucht ffmpeg), `tests/paging.mjs` fürs Nachladen beim Scrollen mit Filtern (Mock mit `MOCK_BULK=2400 MOCK_BULK_RAWS=30` starten: 2400 weitere Fotos, nur die 30 ältesten RAW), `tests/albums.mjs` für Kachelgröße, Zurück aus Alben und Tippen/lange Drücken auf dem Tablet, `tests/dupsave.mjs` für Zurückspringen beim Hintergrund-Speichern, Verwerfen und Versionen löschen, `tests/lensblur.mjs` für die Objektivunschärfe, die mit jedem ONNX-Modell
N×3×H×W → N×H×W in `DEPTH_MODEL` läuft und Vorschau und Server-Ergebnis vergleicht), und
`tests/airetouch.mjs` für Entfernen, Himmel- und Motivmaske – der braucht die echten Modelle
(`LAMA_MODEL`, `SUBJECT_MODEL`, `DEPTH_MODEL`) und im `MOCK_DIR` ein Landschaftsfoto `alps.jpg`
(Himmel über Bergen, ein einzelner Baum auf der Wiese bei etwa 76 % / 54 %).

## Grenzen / Ideen für später

- KI-Masken nur für Himmel und Motiv (keine Personen, Hintergrund, Objektauswahl per Klick)
- Keine Kameraprofile/Kalibrierung und kein Softproof
- Export nur in sRGB

## Lizenz

Copyright © 2026 schgucke87 und Mitwirkende.

Darkroom for Immich ist freie Software: Du darfst sie unter den Bedingungen der
**GNU Affero General Public License, Version 3** ([LICENSE](LICENSE)) nutzen, verändern und
weitergeben. Kurz gesagt: Wer eine veränderte Fassung weitergibt – oder sie über das Netz für
andere betreibt –, muss den Quellcode dieser Fassung unter derselben Lizenz zugänglich machen.
Für die eigene Nutzung, auch verändert, gilt nichts davon. Die Software kommt ohne jede Gewährleistung.

Die App zeigt in den Einstellungen einen Link zum Quellcode (`SOURCE_URL`). Das Docker-Image
enthält Komponenten und KI-Modelle anderer Projekte unter deren eigenen Lizenzen
(Apache-2.0, MIT, BSD, LGPL, GPL u. a.) – Übersicht in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
