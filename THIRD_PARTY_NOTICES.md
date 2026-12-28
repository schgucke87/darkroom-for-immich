# Drittanbieter-Komponenten / Third-party notices

Darkroom for Immich selbst steht unter der **GNU Affero General Public License v3.0** (siehe
[LICENSE](LICENSE)). Das Docker-Image enthält zusätzlich die folgenden Komponenten anderer
Autorinnen und Autoren. Sie stehen unter ihren eigenen Lizenzen; deren Texte liegen im Image
bei den jeweiligen Paketen (Python: `site-packages/<paket>-*.dist-info/`, Debian:
`/usr/share/doc/<paket>/copyright`), die der Modelle unter `/app/models/`.

Darkroom for Immich ist ein unabhängiges Projekt und nicht mit Immich oder FUTO verbunden.
„Immich“ ist der Name des Projekts von FUTO; er wird hier nur genannt, um zu beschreiben,
womit Darkroom zusammenarbeitet.

## KI-Modelle (werden beim Bauen des Images geladen, per Prüfsumme festgelegt)

| Modell | Zweck | Herkunft | Lizenz |
|---|---|---|---|
| SCUNet (real noise, PSNR) – Kai Zhang u. a. | KI-Entrauschen | [cszn/KAIR](https://github.com/cszn/KAIR), nach ONNX exportiert (`tools/denoise_model`, Netzcode aus SCUNet) | Apache-2.0 (`LICENSE-SCUNet`) |
| LaMa – Suvorov u. a. (Samsung AI Center) | Objekte entfernen | [advimman/lama](https://github.com/advimman/lama), ONNX aus [OpenCV Zoo](https://github.com/opencv/opencv_zoo/tree/main/models/inpainting_lama), Gewichte beim Bauen nach float32 umgerechnet (`tools/lama_model`) | Apache-2.0 |
| Depth Anything V2 **Small** – Lihe Yang u. a. | Tiefenkarte (Objektivunschärfe, Himmel) | [DepthAnything/Depth-Anything-V2](https://github.com/DepthAnything/Depth-Anything-V2), ONNX von [fabio-sim/Depth-Anything-ONNX](https://github.com/fabio-sim/Depth-Anything-ONNX) (MIT) | Apache-2.0 (nur die Small-Variante; Base/Large sind CC-BY-NC-4.0 und werden **nicht** verwendet) |
| ISNet / DIS (general use) – Xuebin Qin u. a. | Motiv-Maske | [xuebinqin/DIS](https://github.com/xuebinqin/DIS), ONNX von [danielgatis/rembg](https://github.com/danielgatis/rembg) (MIT) | Apache-2.0 |

## Python-Pakete (`requirements.txt`)

| Paket | Lizenz | Enthält (gebündelte Bibliotheken) |
|---|---|---|
| FastAPI, Starlette, Pydantic | MIT, BSD-3-Clause, MIT | |
| Uvicorn, httpx | BSD-3-Clause | |
| python-multipart, tzdata | Apache-2.0 | |
| NumPy | BSD-3-Clause (u. a.) | OpenBLAS (BSD-3-Clause) |
| opencv-python-headless | Apache-2.0 | FFmpeg-Bibliotheken (LGPL-2.1+), libaom, dav1d, libavif u. a. – siehe `LICENSE-3RD-PARTY.txt` im Paket |
| Pillow | MIT-CMU | libjpeg-turbo, libpng, libtiff, libwebp u. a. |
| pillow-heif | BSD-3-Clause; **die Binär-Wheels als Ganzes GPL-2.0** | libheif, libde265 (LGPL-3.0), x265 (GPL-2.0+) – siehe `LICENSES_bundled.txt` im Paket |
| rawpy | MIT | LibRaw (LGPL-2.1 oder CDDL-1.0), LittleCMS (MIT), Jasper, libjpeg |
| lensfunpy | MIT | lensfun-Bibliothek (LGPL-3.0), lensfun-Objektivdatenbank (CC-BY-SA-3.0) |
| tifffile | BSD-3-Clause | |
| onnxruntime / onnxruntime-gpu | MIT | |
| NVIDIA CUDA/cuDNN-Laufzeitbibliotheken (nur `:latest-cuda`) | NVIDIA-Lizenzbedingungen (Weitergabe der Laufzeitbibliotheken erlaubt) | |

## Darkroom-Helfer für Windows (eigener Download)

Die ZIP enthält Python (PSF-2.0) samt Tcl/Tk, OpenSSL u. a. aus [python-build-standalone](https://github.com/astral-sh/python-build-standalone)
(Lizenztexte im Ordner `python`). NumPy, onnxruntime-gpu und die NVIDIA-Laufzeitbibliotheken lädt der erste Start direkt von PyPI.

## Debian-Pakete (Basis-Image `python:3.13-slim`)

| Paket | Lizenz |
|---|---|
| FFmpeg (`ffmpeg`, Debian-Build) | GPL-2.0+ (Debian baut mit GPL-Teilen) |
| ExifTool (`libimage-exiftool-perl`) | wie Perl: Artistic License oder GPL-1.0+ |
| libglvnd (`libgl1`), GLib (`libglib2.0-0`) | MIT-artig, LGPL-2.1+ |
| übrige Debian-Grundpakete | jeweils in `/usr/share/doc/<paket>/copyright` |

Der Quellcode der Debian-Pakete ist über Debian erhältlich
([sources.debian.org](https://sources.debian.org), [snapshot.debian.org](https://snapshot.debian.org)),
der der Python-Pakete auf [PyPI](https://pypi.org) bzw. den oben verlinkten Projektseiten
(Versionen: `requirements.txt` und `Dockerfile`).
