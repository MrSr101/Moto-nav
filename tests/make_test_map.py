"""Cria um mapa vetorial minúsculo (formato PMTiles, esquema Protomaps) para os testes do mapa sem rede."""
import gzip, sys
import mapbox_vector_tile
from pmtiles.writer import Writer
from pmtiles.tile import zxy_to_tileid, TileType, Compression


def tile(z):
    earth = {"name": "earth", "features": [{"geometry": "POLYGON ((0 0, 4096 0, 4096 4096, 0 4096, 0 0))", "properties": {"kind": "earth"}}]}
    roads = {"name": "roads", "features": [{"geometry": "LINESTRING (0 2048, 4096 2100)", "properties": {"kind": "major_road", "name": "N247"}}]}
    return gzip.compress(mapbox_vector_tile.encode([earth, roads]))


def main(out):
    with open(out, "wb") as f:
        w = Writer(f)
        for z in range(0, 3):
            for x in range(2 ** z):
                for y in range(2 ** z):
                    w.write_tile(zxy_to_tileid(z, x, y), tile(z))
        w.finalize({"tile_type": TileType.MVT, "tile_compression": Compression.GZIP, "min_zoom": 0, "max_zoom": 2,
                    "min_lon_e7": -1800000000, "min_lat_e7": -850000000, "max_lon_e7": 1800000000, "max_lat_e7": 850000000,
                    "center_zoom": 0, "center_lon_e7": 0, "center_lat_e7": 0},
                   {"vector_layers": [{"id": "earth", "fields": {}}, {"id": "roads", "fields": {}}]})


if __name__ == "__main__":
    main(sys.argv[1])
