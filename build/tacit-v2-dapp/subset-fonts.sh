#!/bin/sh
# Writes fonts/: three of the page's four fonts cut down to what the page draws with them. build.mjs only reads the cut files (they are committed), so a
# build needs none of this. Run it again only when the page's text gains a character outside TEXT below, or the wordmark changes:
#   sh build/tacit-v2-dapp/subset-fonts.sh        (needs Python with fontTools and brotli: pip install fonttools brotli; PYTHON names another interpreter)
# The files here were made with fontTools 4.63.0 and brotli 1.2.1; the same versions give the same bytes.
#
# What stays in each font:
#   TEXT      printable ASCII, the punctuation the page's own text and styles hold, and the three currency signs the amount box tells a person to
#             leave out. Any other character (a name someone typed, a wallet's own message) is drawn by the system's font, as the arrows and the
#             "about equal" sign always were: no font here ever held them.
#   WORDMARK  the italic face draws one thing, the word "tacit" in the header, so it holds those four letters.
#   FEATURES  kerning, ligatures and tabular figures, which the page's styles use; the fraction and superior figures no style asks for are left out.
#   NAMES     each glyph keeps its name (--glyph-names, a few hundred bytes a font): without the names Chrome on macOS draws text of 8 to 18 px with
#             slightly different pixels than the full font does, though the outlines are the same.
# Each font keeps its name table (copyright and licence, the SIL Open Font License: dapp/fonts/*-OFL.txt), its metrics and its outlines as they were.
# The fourth font, IBM Plex Mono, is carried whole (dapp/fonts/ibm-plex-mono-400-latin.woff2): its licence reserves the name "Plex" for unmodified
# copies, and a cut font is a modified one.
# tests/tacit-v2-dapp-fonts.test.mjs draws the page's characters with the full and the cut fonts in Chrome and compares them pixel by pixel.
set -eu
cd "$(dirname "$0")"
SRC=../../dapp/fonts
OUT=fonts
TEXT='U+0020-007E,U+00A0,U+00A3,U+00A5,U+00B7,U+00D7,U+2013,U+2014,U+2018,U+2019,U+201C,U+201D,U+2022,U+2026,U+203A,U+20AC'
WORDMARK='U+0061,U+0063,U+0069,U+0074'
FEATURES='kern,liga,tnum,ccmp,locl,mark,mkmk'
mkdir -p "$OUT"
cut() { "${PYTHON:-python3}" -I -m fontTools.subset "$SRC/$1" --flavor=woff2 --output-file="$OUT/$2" --unicodes="$3" --layout-features="$FEATURES" --name-IDs='*' --glyph-names; }
cut schibsted-grotesk-latin.woff2 schibsted-grotesk.woff2 "$TEXT"
cut instrument-serif-400-latin.woff2 instrument-serif-400.woff2 "$TEXT"
cut instrument-serif-400i-latin.woff2 instrument-serif-400i.woff2 "$WORDMARK"
ls -l "$OUT"
