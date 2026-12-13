# Sofia Live Transport

Live map of Sofia's buses, trams, trolleybuses and metro (data: gtfs.sofiatraffic.bg).

Open it: https://flame-petrov.github.io/sofia-transport/

On a phone, use "Add to Home screen" to get an app icon.

<img width="1919" height="911" alt="Sofia Public Transport" src="https://github.com/user-attachments/assets/c4c20a91-378c-4cae-9b4d-c48b4b780991" />

## Working on the app

Start with the [repository map and guide index](docs/README.md). The [agent guide](AGENTS.md) maps rider actions to source files and describes the current work.

Run `python build.py`, `python build.py --check` and `node --test tests/*.test.cjs` from this folder. Edit `src/` and regenerate the hosted page and tiles before publishing.
