"""Run the RAW, composite, film bypass and written HDR print through a fresh native workspace."""
import argparse
import base64
from copy import deepcopy
import struct
import zlib
import hashlib
import io
import math
from pathlib import Path
from tempfile import TemporaryDirectory
from verify_native import fixture, SETTINGS
from verify_output import verify_outputs
from verify_lcp import verify_lcp
from verify_input import verify_inputs
from workspace import Workspace


def verify_gain_jpeg(data):
    from hdr_jpeg import segments
    headers = list(segments(data))
    assert headers[0][2] == 0xe0 and headers[0][3].startswith(b"JFIF\0")
    assert headers[0][3].endswith(b"AMPF")
    assert sum(code == 0xe0 and payload.startswith(b"JFIF\0") for _, _, code, payload in headers) == 1
    tiff = data.index(b"MPF\0") + 4
    first_size = struct.unpack_from(">I", data, tiff + 50 + 4)[0]
    gain_size, offset = struct.unpack_from(">II", data, tiff + 50 + 20)
    assert first_size == tiff + offset and first_size + gain_size == len(data)
    assert data[first_size:first_size+2] == b"\xff\xd8"
    assert f'Item:Length="{gain_size}"'.encode() in data[:first_size]


def verify_jfif_headers():
    from hdr_jpeg import camera_jfif, marker, SOI
    exif = marker(0xe1, b"Exif\0\0metadata")
    scan = b"\xff\xdaencoded pixels\xff\xd9"
    original = SOI + exif + scan
    header, rest = camera_jfif(original)
    assert rest == original and header == marker(0xe0, b"JFIF\0\x01\x01\0\0\x01\0\x01\0\0AMPF")
    density = b"JFIF\0\x01\x01\x01" + struct.pack(">HHBB", 300, 240, 0, 0)
    for suffix in (b"", b"AMPF"):
        header, rest = camera_jfif(SOI + exif + marker(0xe0, density + suffix) + scan)
        assert rest == original and header == marker(0xe0, density + b"AMPF")


def verify(saved_jpeg=None):
    verify_jfif_headers()
    ws = Workspace()
    def send(method, params, data=b""):
        header, output, _ = ws.run(method, deepcopy(params), io.BytesIO(data), len(data))
        if not header["ok"]:
            raise AssertionError((method,header["error"]))
        if not output:
            return header["result"], b""
        with output:
            return header["result"], output.read()
    def open_render(source, decode, params):
        frame, _ = send("open", {"path":source,"decode":decode,"params":params})
        try:
            result, pixels = send("render", {"session":frame["session"],"tier":"full","format":"rgba16","display":"srgb"})
            return (result["image"]["width"],result["image"]["height"]), hashlib.sha256(pixels).hexdigest()
        finally:
            send("close",{"session":frame["session"]})
    try:
        with TemporaryDirectory() as directory:
            folder = Path(directory)
            fixture(folder)
            files = {}
            for name in ("sensor.dng", "target.tif"):
                data = (folder/name).read_bytes()
                files[name] = ws.upload(name, None, None, io.BytesIO(data), len(data))["path"]
        raw, raster = files["sensor.dng"], files["target.tif"]
        plain = {**SETTINGS,"product_defaults":True, "auto_exposure":False, "glare_active":False,"grain_active":False}
        bypass = {**plain,"film_bypass":True}
        verify_inputs(ws, send, bypass)
        shot = {"mode":"as_shot"}
        custom = {"mode":"custom","temperature_k":8400,"tint":20}
        probes = [
            ("compatible camera","compatible16",shot),
            ("compatible custom","compatible16",custom),
            ("headroom camera","headroom",shot),
            ("headroom custom","headroom",custom),
            ("headroom camera temperature","headroom",{**custom,"camera_temperature":True}),
            ("headroom camera tint","headroom",{**custom,"camera_tint":True}),
        ]
        results = {}
        for name, mode, wb in probes:
            results[name] = open_render(raw, {"raw_mode":mode,"white_balance":wb}, bypass)[1]
        assert len(set(results.values())) == len(probes), results
        for treatment in ("source-reference.1","source-reference.2"):
            results[treatment] = open_render(raw,{"raw_exposure_treatment":treatment},bypass)[1]
        assert results["source-reference.1"] != results["source-reference.2"]
        changed_film={**bypass,"film_stock":"kodak_gold_200","print_exposure":1.8}
        assert open_render(raster, {},bypass) == open_render(raster,{},changed_film)
        assert open_render(raster,{},plain) != open_render(raster,{},bypass)
        print("RAW: six range and WB paths have distinct pixel hashes; +1 EV source reference and film bypass verified",flush=True)
        background = open_render(raster,{},plain)
        a = {"quarter_turns":0,"scale":1,"x":0,"y":0}
        modern = {"second":raw,"first_ev":-1,"second_ev":-1, "first_placement":a, "second_placement":a,
                  "second_decode":{"raw_mode":"headroom","white_balance":custom}}
        cases = [modern, {**modern,"second_placement":{**a,"scale":2,"flipped":True}},
                 {**modern,"first_ev":0}, {**modern,"second_meter":"balanced"},
                 {**modern,"second_decode":{"raw_mode":"headroom","white_balance":shot}}]
        doubles = [open_render(raster,{"double":item},plain) for item in cases]
        assert len({code for size,code in doubles}) == len(cases)
        assert all(size == background[0] for size,_ in doubles)
        def double_reading(options):
            frame, _ = send("open", {"path":raster, "decode":{"double":options}, "params":plain})
            try:
                return {k:v for k,v in frame["pair"].items() if k.endswith("_reading_ev")}
            finally:
                send("close", {"session":frame["session"]})
        metered = {**modern, "first_meter":"balanced", "second_meter":"balanced"}
        measured = double_reading(metered)
        assert set(measured) == {"first_reading_ev", "second_reading_ev"}
        for ev in (-8, 8):
            assert double_reading({**metered, "whole_ev":ev}) == measured
        only_bottom = {**metered, "second_placement":{**a, "hidden":True}}
        assert double_reading(only_bottom) == {"first_reading_ev":measured["first_reading_ev"]}
        assert double_reading({**metered, "first_placement":{**a,"hidden":True}}) == {"second_reading_ev":measured["second_reading_ev"]}
        # A mirrored left crop sees the same light as an unmirrored right crop.
        def window_ev(x, flipped):
            return double_reading({**only_bottom, "first_meter":"average",
                "first_placement":{**a,"scale":2,"x":x,"flipped":flipped}})["first_reading_ev"]
        assert abs(window_ev(-1, True) - window_ev(1, False)) < .001
        assert abs(window_ev(-1, True) - window_ev(-1, False)) > .001
        moved = {**metered, "first_placement":{**a, "scale":3, "x":-1, "y":-1}}
        remeasured = double_reading(moved)
        assert abs(remeasured["first_reading_ev"] - measured["first_reading_ev"]) > .001
        assert double_reading({**moved, **measured}) == measured
        assert double_reading({**moved, **measured, "first_meter":""}) == {"second_reading_ev":measured["second_reading_ev"]}
        assert open_render(raster, {"double":moved}, plain) != open_render(raster, {"double":{**moved, **measured}}, plain)
        print(f"Double exposure: fresh {remeasured}, retained {measured} after moving the first frame, independent switches verified", flush=True)
        level = open_render(raster,{"pair":{**modern,"turned":False}},plain)
        turned = open_render(raster,{"pair":{**modern,"turned":True}},plain)
        swap = open_render(raster,{"pair":{**modern,"turned":False,"swap":True}},plain)
        assert level[0][0]>level[0][1] and turned[0][0]<turned[0][1] and swap!=level
        gate={"gate_ratio":1.5,"photo":{"angle":0,"quarterTurns":0}}
        for x in (.1,.4):
            gate["geometry"] = {"crop":{"x":x,"y":.1,"width":.5,"height":.5}}
            size, code = open_render(raster,{"cut":gate},plain)
            assert size == (48,32)
            if x == .1: left_code = code
            else: assert code != left_code
        edge = {**plain,"overscan_active":True,"overscan_format":"135","overscan_mode":"strip",
                "overscan_frame_seed":23,"overscan_camera_seed":33,"overscan_edge_text":"DIRECTION"}
        measure, _ = send("open", {"path":raster, "params":edge})
        measure_id = measure["session"]
        initial, _ = send("overscan_geometry", {"session":measure_id})
        planned, _ = send("overscan_geometry", {"session":measure_id, "frame_width":96, "frame_height":64})
        large, _ = send("overscan_geometry", {"session":measure_id, "frame_width":18000, "frame_height":12000})
        unchanged, _ = send("overscan_geometry", {"session":measure_id})
        assert initial == unchanged and planned["valid"] and large["canvas_w"] > 18000
        image, _ = send("render", {"session":measure_id, "tier":"full", "format":"rgba16", "display":"srgb"})
        assert (planned["canvas_w"], planned["canvas_h"]) == (image["image"]["width"], image["image"]["height"])
        after, _ = send("overscan_geometry", {"session":measure_id})
        assert planned == after, (planned, after)
        send("close", {"session":measure_id})
        across = open_render(raster,{"cut":{"gate_ratio":1.5,"host_turns":0}},edge)
        back = open_render(raster,{"cut":{"gate_ratio":1.5,"host_turns":2}},edge)
        assert across[0] == back[0] and across[1] != back[1]
        square = {**edge,"overscan_format":"120_6x6"}
        gate_views = [open_render(raster,{"cut":{"gate_ratio":1,"host_turns":n}},square) for n in range(4)]
        assert gate_views[0][0] == gate_views[1][0][::-1] and len({c for _,c in gate_views})==4
        print("Four physical film directions and their scan orientations verified",flush=True)
        print("Two gate framings, five double exposures and three half-frame layouts verified",flush=True)
        verify_outputs(ws,send,raster,plain)
        verify_lcp(ws, send, raw, bypass)
        frame,_ = send("open", {"path":raster,"params":plain})
        session=frame["session"]
        info,pixels = send("render",{"session":session,"tier":"full","format":"rgba16","display":"srgb"})
        opts = {"format":"jpeg","color_space":"sRGB","quality":92,"width":info["image"]["width"],"height":info["image"]["height"]}
        sdr,_ = send("write_image", {**opts,"path":"/exports/base.jpg"},pixels)
        hdr,_ = send("write_image", {**opts,"path":"/exports/gain.jpg","hdr_session":session,"hdr_headroom":4},pixels)
        assert hdr.get("hdr")=="Ultra HDR JPEG", hdr
        base = ws.outputs[sdr["path"]].read_bytes()
        merged = ws.outputs[hdr["path"]].read_bytes()
        scan = base[base.index(b"\xff\xda"):]
        assert merged.count(scan)==1 and b'Item:Semantic="GainMap"' in merged and b'hdrgm:GainMapMax="2.000000"' in merged
        assert merged.count(b"MPF\0")==1
        verify_gain_jpeg(merged)
        heif,_ = send("write_image", {**opts,"format":"heif","path":"/exports/gain.heic","hdr_session":session,"hdr_headroom":4},pixels)
        saved_heif = ws.outputs[heif["path"]].read_bytes()
        assert heif.get("hdr") == "ISO HDR HEIF" and b'tmap' in saved_heif
        count = len(ws.outputs)
        preview, binary = send("hdr_preview",{**opts,"hdr_session":session,"hdr_headroom":4},pixels)
        assert preview.get("hdr")=="Ultra HDR JPEG" and b"MPF\0" in binary and len(ws.outputs)==count
        verify_gain_jpeg(binary)
        assert preview["gain_map_layout"] == "iso" and b'hdrgm:Gamma="1.000000"' in binary
        assert b'Apple iOS' not in binary and b'hdrgm:GainMapMax="2.000000"' in binary
        assert preview["histogram_stops"] == 2
        # A uniform patch at the Edit curve marker must land at SDR white.
        curve, _ = send("hdr_curve", {"session": session, "headroom": 4})
        crossing = preview["sdr_white_crossing"]
        assert 0 < crossing < 1
        linear = crossing / 12.92 if crossing <= .04045 else ((crossing + .055) / 1.055) ** 2.4
        lo, hi = curve["domain_log2_y"]
        position = min(255, max(0, 255 * (math.log2(linear) - lo) / (hi - lo)))
        lower = min(254, int(position))
        a, b = curve["ks"][lower:lower+2]
        gain = a + (b - a) * (position - lower)
        assert abs(linear * 2**gain - 1) < 1e-5
        assert len(preview["histogram"]) == 4
        assert all(len(channel)==320 and sum(channel)==opts["width"]*opts["height"] for channel in preview["histogram"])
        assert b"Apple iOS" in saved_heif and b"Apple iOS" in merged
        assert b"urn:com:apple:photo:2020:aux:hdrgainmap" in saved_heif
        assert b'HDRGainMap:HDRGainMapVersion="131072"' in merged
        assert b'urn:iso:std:iso:ts:21496:-1' in merged
        # The page supports 4 stops even though Apple's camera metadata stops at 3.
        full_preview, full_jpeg = send("hdr_preview", {**opts, "hdr_session":session, "hdr_headroom":16}, pixels)
        assert full_preview["gain_map_layout"] == "iso" and full_preview["top"] == 4
        assert full_preview["histogram_stops"] == 4 and len(full_preview["histogram"][0]) == 384
        assert b'hdrgm:GainMapMax="4.000000"' in full_jpeg and b'hdrgm:Gamma="1.000000"' in full_jpeg
        assert b'HDRGainMap:HDRGainMapVersion' not in full_jpeg and b'Apple iOS' not in full_jpeg
        from apple_gain import iso_metadata
        assert b"urn:iso:std:iso:ts:21496:-1\0" + iso_metadata(4, 1) in full_jpeg
        high_file, _ = send("write_image", {**opts, "path":"/exports/high.jpg", "hdr_session":session, "hdr_headroom":16}, pixels)
        high_bytes = ws.outputs[high_file["path"]].read_bytes()
        assert b'hdrgm:GainMapMax="3.000000"' in high_bytes and b"Apple iOS" in high_bytes
        # Both use the same underlying session. The two encoded maps must differ.
        assert full_jpeg[full_jpeg.rfind(b"\xff\xda"):] != high_bytes[high_bytes.rfind(b"\xff\xda"):]
        target = "/exports/pending.jpg"
        stage = ws.export_stage({"action":"begin","target":target})["stage"]
        send("write_image",{**opts,"path":stage},pixels)
        assert target not in ws.outputs and stage in ws.outputs
        ws.export_stage({"action":"discard","stage":stage})
        assert target not in ws.outputs and stage not in ws.outputs
        stage = ws.export_stage({"action":"begin","target":target})["stage"]
        send("write_image",{**opts,"path":stage},pixels)
        ws.export_stage({"action":"commit","stage":stage})
        before = ws.outputs[target].read_bytes()
        stage = ws.export_stage({"action":"begin","target":target,"overwrite":True})["stage"]
        ws.export_stage({"action":"discard","stage":stage})
        from native import Failure
        try:
            send("write_image",{**opts,"path":stage},pixels)
        except Failure as exc:
            assert exc.code == "cancelled"
        else:
            raise AssertionError("A cancelled writer produced a file")
        assert ws.outputs[target].read_bytes() == before
        # Opaque white across the full frame must remove every gain code.
        width,height=opts["width"],opts["height"]
        chunk=lambda kind,data: struct.pack(">I",len(data))+kind+data+struct.pack(">I",zlib.crc32(kind+data)&0xffffffff)
        png=b"\x89PNG\r\n\x1a\n"+chunk(b"IHDR",struct.pack(">IIBBBBB",width,height,8,6,0,0,0))
        png+=chunk(b"IDAT",zlib.compress((b"\0"+b"\xff"*(4*width))*height))+chunk(b"IEND",b"")
        blob=ws.append_blob(None,0,io.BytesIO(png),len(png))["id"]
        mark={"blob":blob,"x":0,"y":0,"width":width,"height":height}
        marked,mark_image=send("hdr_preview",{**opts,"hdr_session":session,"hdr_headroom":4,"watermark_patch":mark},pixels)
        assert marked.get("hdr")=="Ultra HDR JPEG" and b"MPF\0" in mark_image and blob not in ws.blobs
        for channel in marked["histogram"]:
            assert channel[255] == width*height and sum(channel) == width*height, channel
        assert marked["histogram"] != preview["histogram"]
        print("HDR preview: four-stop ISO map, three-stop camera export and stamped white histogram verified", flush=True)
        # Verify a real slide's second scan, and that the session returns exactly to its SDR develop.
        slide_params={**plain,"film_stock":"kodak_ektachrome_100","scan_film":True,"scan_hdr_stretch":True,"grain_seed":49}
        slide,_=send("open",{"path":raster,"params":slide_params})
        slide_id=slide["session"]
        slide_info,slide_pixels=send("render",{"session":slide_id,"tier":"full","format":"rgba16","display":"srgb"})
        current,_=send("get_params",{"session":slide_id})
        slide_data={}
        for fmt,ext in (("jpeg","jpg"),("heif","heic")):
            name="/exports/slide."+ext
            got,_=send("write_image",{**opts,"format":fmt,"path":name,"hdr_session":slide_id,"hdr_headroom":4,"hdr_slide":True},slide_pixels)
            assert got.get("hdr"),got
            slide_data[fmt]=ws.outputs[name].read_bytes()
        restored,_=send("get_params",{"session":slide_id})
        assert current==restored
        send("close",{"session":slide_id})
        print("JPEG and HEIF gain maps, a second slide scan, HDR preview and a watermark verified",flush=True)
        if saved_jpeg == '-':
            print('MARKED='+base64.b64encode(mark_image).decode('ascii'))
            print('PREVIEW4='+base64.b64encode(full_jpeg).decode('ascii'))
            for fmt,encoded in slide_data.items(): print('SLIDE_'+fmt.upper()+'='+base64.b64encode(encoded).decode('ascii'))
            print('HEIF='+base64.b64encode(saved_heif).decode('ascii'))
            print('JPEG='+base64.b64encode(merged).decode('ascii'))
        elif saved_jpeg:
            Path(saved_jpeg).write_bytes(merged)
        print("JPEG HDR: session H=4, unchanged base JPEG scan and indexed full-size auxiliary image verified",flush=True)
    finally:
        ws.shutdown()


if __name__ == "__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--save-jpeg")
    verify(parser.parse_args().save_jpeg)
