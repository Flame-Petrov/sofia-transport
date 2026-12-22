"""Build the standalone Sofia Live Transport page using Python 3."""

import argparse
import base64
import gzip
import hashlib
import json
from pathlib import Path
import re
from tempfile import NamedTemporaryFile


SITE = Path(__file__).resolve().parent
SOURCE = SITE / "src"
LOCAL_RELEASE = "114_public-transport.html"
INCLUDE = re.compile(r"^\{\{include ([\w./-]+)\}\}\n", re.MULTILINE)


def split_tile_table(content, var):
    """A prepared-tile source file: its head and its {"x/y": base64} table, whose keys are checked."""
    head, table = content.split(f"  var {var} = ", 1)
    entries = json.loads(table.strip().removesuffix(";"))
    for key in entries:
        if not re.fullmatch(r"\d+/\d+", key):
            raise ValueError(f"Invalid tile key in {var}: {key}")
    return head, entries


def tile_table_js(head, var, manifest, compact):
    separators = (",", ":") if compact else None   # the building table has always used json's default spacing
    return head + f"  var {var} = " + json.dumps(manifest, separators=separators) + ";\n"


def render(standalone):
    tiles = {}
    template = SOURCE / "page.html"
    used = {template}

    def hosted_tile(relative, data):
        """The hosted page fetches each prepared tile from its own file when it is first needed."""
        tiles[SITE / relative] = data
        # City shells and their shop placements must agree across browser caches.
        if relative.startswith(("tiles/city/", "tiles/shops/")):
            return relative + "?v=" + hashlib.sha256(data).hexdigest()[:12]
        return relative

    def include(match):
        path = (SOURCE / match[1]).resolve()
        if SOURCE not in path.parents or path in used:
            raise ValueError(f"Invalid or repeated include: {match[1]}")
        used.add(path)
        content = path.read_text(encoding="utf-8")
        if path.name == "building-tiles.js" and not standalone:
            head, entries = split_tile_table(content, "sofiaBuildingTiles")
            manifest = {key: hosted_tile(f"tiles/buildings/14/{key}.pbf", gzip.decompress(base64.b64decode(value)))
                        for key, value in entries.items()}
            return tile_table_js(head, "sofiaBuildingTiles", manifest, compact=False)
        if path.name == "road-tiles.js":
            # A leading "-" marks a tile the standalone page leaves out: it keeps an empty entry there,
            # which the app reads as "not prepared here" and shows the flat street lines instead.
            head, entries = split_tile_table(content, "sofiaRoadTiles")
            if standalone:
                manifest = {key: "" if value.startswith("-") else value for key, value in entries.items()}
            else:
                manifest = {key: hosted_tile(f"tiles/roads/15/{key}.bin.gz", base64.b64decode(value.removeprefix("-")))
                            for key, value in entries.items()}
            return tile_table_js(head, "sofiaRoadTiles", manifest, compact=True)
        if path.name == "city-tiles.js" and not standalone:
            head, entries = split_tile_table(content, "sofiaCityTiles")
            manifest = {key: hosted_tile(f"tiles/city/14/{key}.bin.gz", base64.b64decode(value))
                        for key, value in entries.items()}
            return tile_table_js(head, "sofiaCityTiles", manifest, compact=True)
        if path.name == "shop-tiles.js" and not standalone:
            head, entries = split_tile_table(content, "sofiaShopTiles")
            manifest = {key: hosted_tile(f"tiles/shops/14/{key}.bin.gz", base64.b64decode(value))
                        for key, value in entries.items()}
            return tile_table_js(head, "sofiaShopTiles", manifest, compact=True)
        if path.name == "tree-tiles.js" and not standalone:
            # The standalone page embeds every tree tile (the file as it is).
            head, entries = split_tile_table(content, "sofiaTreeTiles")
            manifest = {key: hosted_tile(f"tiles/trees/14/{key}.bin.gz", base64.b64decode(value))
                        for key, value in entries.items()}
            return tile_table_js(head, "sofiaTreeTiles", manifest, compact=True)
        return content

    page = INCLUDE.sub(include, template.read_text(encoding="utf-8"))
    for model in ("bus", "tram", "trolleybus"):
        payload = f"models/{model}.glb"
        if standalone:
            payload = base64.b64encode((SITE / payload).read_bytes()).decode("ascii")
        page = page.replace("{{vehicle-model " + model + "}}", payload)
    # Shop fronts: the hosted page fetches each model when first needed, the numbered release embeds them all.
    shop_models = {}
    for glb in sorted((SITE / "models/shops").glob("*.glb")):
        relative = f"models/shops/{glb.name}"
        shop_models[glb.name] = base64.b64encode(glb.read_bytes()).decode("ascii") if standalone else relative
    page = page.replace("/*{{shop-models}}*/ {}", json.dumps(shop_models, separators=(",", ":")))
    if "{{include " in page:
        raise ValueError("Malformed or nested include in source")
    # The page's Content-Security-Policy runs the app's inline script by its hash.
    scripts = re.findall(r"<script>(.*?)</script>", page, re.DOTALL)
    if len(scripts) != 1:
        raise ValueError(f"Expected one inline script, found {len(scripts)}")
    digest = base64.b64encode(hashlib.sha256(scripts[0].encode("utf-8")).digest()).decode("ascii")
    page = page.replace("{{app-script-hash}}", digest)
    unused = sorted(p for p in SOURCE.rglob("*") if p.suffix in {".js", ".css", ".html"} and p not in used)
    if unused:
        raise ValueError("Source missing from page.html: " + ", ".join(str(p.relative_to(SOURCE)) for p in unused))
    return page.encode("utf-8"), tiles


def write_atomic(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = NamedTemporaryFile(dir=path.parent, delete=False)
    name = Path(tmp.name)
    try:
        with tmp:
            tmp.write(data)
        name.replace(path)
    finally:
        name.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="verify generated files without writing")
    args = parser.parse_args()
    hosted, outputs = render(standalone=False)
    outputs[SITE / "index.html"] = hosted
    if (SITE.parent / "serve.py").is_file():
        outputs[SITE.parent / LOCAL_RELEASE], _ = render(standalone=True)
    stale = [p for p, data in outputs.items() if not p.is_file() or p.read_bytes() != data]
    if args.check and stale:
        parser.exit(1, "Rebuild required: " + ", ".join(str(p) for p in stale) + "\n")
    for path in stale:
        write_atomic(path, outputs[path])
    print(f"Verified {len(outputs)} outputs including {SITE / 'index.html'}")


if __name__ == "__main__":
    main()
