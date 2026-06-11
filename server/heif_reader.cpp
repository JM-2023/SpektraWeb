// Carry the primary picture to the host with its SDR profile or HDR CICP declaration.
#include <libheif/heif.h>
#include <libheif/heif_properties.h>
#include <lcms2.h>
#include <png.h>

#include <algorithm>
#include <array>
#include <cctype>
#include <cmath>
#include <cstdio>
#include <cstdint>
#include <cstring>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

namespace {
using Bytes = std::vector<unsigned char>;
void check(heif_error e) { if (e.code != heif_error_Ok) throw std::runtime_error(e.message); }

Bytes make_profile(const heif_color_profile_nclx* n) {
    cmsHPROFILE profile = nullptr;
    if (!n || (n->color_primaries == 2 && (n->transfer_characteristics == 2 || n->transfer_characteristics == 13))) {
        profile = cmsCreate_sRGBProfile();
    } else {
        double g, a = 1, b = 0, c = 1, d = 0;
        switch (n->transfer_characteristics) {
            case 13: g = 2.4; a = 1/1.055; b = .055/1.055; c = 1/12.92; d = .04045; break;
            case 1: case 6: case 14: case 15: {
                const double alpha = n->transfer_characteristics == 15 ? 1.0993 : 1.099;
                g = 1/.45; a = 1/alpha; b = (alpha-1)/alpha; c = 1/4.5;
                d = n->transfer_characteristics == 15 ? .08145 : .081; break;
            }
            case 4: g = 2.2; break;
            case 5: g = 2.8; break;
            case 8: g = 1.0; break;
            default: throw std::runtime_error("Unsupported HEIF transfer function. Export a colour-tagged SDR TIFF.");
        }
        cmsCIExyY white{n->color_primary_white_x, n->color_primary_white_y, 1};
        cmsCIExyYTRIPLE p{{n->color_primary_red_x,n->color_primary_red_y,1},
                          {n->color_primary_green_x,n->color_primary_green_y,1},
                          {n->color_primary_blue_x,n->color_primary_blue_y,1}};
        if (!(white.y > 0 && p.Green.y > 0))
            throw std::runtime_error("Unknown HEIF colour primaries. Export a colour-tagged SDR TIFF.");
        const double parameters[] = {g, a, b, c, d};
        cmsToneCurve* curve = cmsBuildParametricToneCurve(nullptr, 4, parameters);
        if (!curve) throw std::bad_alloc();
        cmsToneCurve* channels[] = {curve, curve, curve};
        profile = cmsCreateRGBProfile(&white, &p, channels);
        cmsFreeToneCurve(curve);
    }
    if (!profile) throw std::runtime_error("Cannot represent the HEIF colour profile");
    std::unique_ptr<void, decltype(&cmsCloseProfile)> owner(profile, cmsCloseProfile);
    cmsUInt32Number len = 0;
    if (!cmsSaveProfileToMem(profile, nullptr, &len)) throw std::runtime_error("Cannot size the HEIF colour profile");
    Bytes out(len);
    if (!cmsSaveProfileToMem(profile, out.data(), &len)) throw std::runtime_error("Cannot save the HEIF colour profile");
    return out;
}

uint32_t u32(const uint8_t* b, bool little) {
    if (little) return uint32_t(b[0]) | uint32_t(b[1]) << 8 | uint32_t(b[2]) << 16 | uint32_t(b[3]) << 24;
    return uint32_t(b[3]) | uint32_t(b[2]) << 8 | uint32_t(b[1]) << 16 | uint32_t(b[0]) << 24;
}
unsigned u16(const uint8_t* b, bool little) { return little ? b[0] + 256u*b[1] : b[1] + 256u*b[0]; }

Bytes metadata(heif_image_handle* handle, bool apply_container_orientation) {
    heif_item_id id;
    if (heif_image_handle_get_list_of_metadata_block_IDs(handle, "Exif", &id, 1) != 1) return {};
    const size_t size = heif_image_handle_get_metadata_size(handle, id);
    if (size < 12 || size > 16*1024*1024) throw std::runtime_error("Invalid HEIF EXIF size");
    Bytes raw(size);
    check(heif_image_handle_get_metadata(handle, id, raw.data()));
    const size_t offset = u32(raw.data(), false);
    if (offset > size - 12) throw std::runtime_error("Invalid HEIF EXIF offset");
    Bytes tiff(raw.begin()+4+offset, raw.end());
    if (!apply_container_orientation) return tiff;
    // libheif already applied irot/imir. Suppress the duplicate TIFF orientation,
    // retaining every other EXIF field. A file with only EXIF is turned by the native host.
    const bool le = tiff[0] == 'I' && tiff[1] == 'I';
    if (!le && !(tiff[0] == 'M' && tiff[1] == 'M')) throw std::runtime_error("Malformed HEIF EXIF");
    const size_t pos = u32(tiff.data()+4, le);
    if (pos > tiff.size()-2) throw std::runtime_error("Malformed HEIF EXIF directory");
    const unsigned count = u16(tiff.data()+pos, le);
    for (unsigned i=0; i<count; ++i) {
        const size_t at = pos+2+12*i;
        if (at+12 > tiff.size()) throw std::runtime_error("Truncated HEIF EXIF");
        auto* e = tiff.data()+at;
        if (u16(e,le) == 274 && u16(e+2,le) == 3 && u32(e+4,le) == 1) {
            e[8] = le ? 1 : 0; e[9] = le ? 0 : 1;
        }
    }
    return tiff;
}

using Cicp = std::array<unsigned char,4>;

void png_file(const char* path, heif_image* img, int depth, const Bytes& profile, const Bytes& exif, const Cicp& cicp) {
    const int w = heif_image_get_width(img, heif_channel_interleaved);
    const int h = heif_image_get_height(img, heif_channel_interleaved);
    int stride = 0;
    const auto* samples = heif_image_get_plane_readonly(img, heif_channel_interleaved, &stride);
    if (!samples || w<=0 || h<=0 || depth<1 || depth>16) throw std::runtime_error("Invalid HEIF RGB plane");
    std::unique_ptr<FILE, decltype(&std::fclose)> fp(std::fopen(path, "wb"), std::fclose);
    if (!fp) throw std::runtime_error("Cannot create decoded picture");
    Bytes row(static_cast<size_t>(w)*6);
    png_structp png = png_create_write_struct(PNG_LIBPNG_VER_STRING, nullptr, nullptr, nullptr);
    if (!png) throw std::bad_alloc();
    png_infop info = png_create_info_struct(png);
    if (!info || setjmp(png_jmpbuf(png))) { png_destroy_write_struct(&png,&info); throw std::runtime_error("Cannot write decoded PNG"); }
    png_init_io(png, fp.get());
    png_set_compression_level(png, 1);
    png_set_IHDR(png,info,w,h,depth>8 ? 16 : 8,PNG_COLOR_TYPE_RGB,PNG_INTERLACE_NONE,PNG_COMPRESSION_TYPE_BASE,PNG_FILTER_TYPE_BASE);
    if (!profile.empty()) png_set_iCCP(png,info,"HEIF colour",PNG_COMPRESSION_TYPE_BASE,profile.data(),profile.size());
    if (!exif.empty()) png_set_eXIf_1(png,info,exif.size(),const_cast<png_bytep>(exif.data()));
    png_write_info(png,info);
    if (cicp[1] == 16 || cicp[1] == 18)
        png_write_chunk(png, reinterpret_cast<png_const_bytep>("cICP"), cicp.data(), cicp.size());
    const unsigned top = (1u << depth)-1;
    for (int y=0; y<h; ++y) {
        const auto* in = samples+static_cast<size_t>(y)*stride;
        if (depth > 8 && depth < 16) {
            for (size_t i=0; i<row.size(); i+=2) {
                const unsigned v=(u16(in+i,false)*65535u+top/2)/top;
                row[i]=v>>8; row[i+1]=v&255;
            }
            png_write_row(png,row.data());
        } else png_write_row(png,in);
    }
    png_write_end(png,nullptr);
    png_destroy_write_struct(&png,&info);
}

void decode(const char* input, const char* output) {
    auto* ctx = heif_context_alloc();
    if (!ctx) throw std::bad_alloc();
    std::unique_ptr<heif_context, decltype(&heif_context_free)> ctx_owner(ctx,heif_context_free);
    check(heif_context_read_from_file(ctx,input,nullptr));
    heif_image_handle* handle = nullptr;
    check(heif_context_get_primary_image_handle(ctx,&handle));
    std::unique_ptr<heif_image_handle, decltype(&heif_image_handle_release)> handle_owner(handle,heif_image_handle_release);
    const int w = heif_image_handle_get_width(handle), h = heif_image_handle_get_height(handle);
    if (w <= 0 || h <= 0 || uint64_t(w)*h > 14204ULL*10652) throw std::runtime_error("HEIF exceeds engine pixel limit");
    const int n_aux = heif_image_handle_get_number_of_auxiliary_images(handle,0);
    std::vector<heif_item_id> ids(n_aux);
    heif_image_handle_get_list_of_auxiliary_image_IDs(handle,0,ids.data(),n_aux);
    for (auto id : ids) {
        heif_image_handle* aux=nullptr;
        check(heif_image_handle_get_auxiliary_image_handle(handle,id,&aux));
        std::unique_ptr<heif_image_handle, decltype(&heif_image_handle_release)> holder(aux,heif_image_handle_release);
        const char* type=nullptr;
        check(heif_image_handle_get_auxiliary_type(aux,&type));
        std::string text = type ? type : "";
        heif_image_handle_release_auxiliary_type(aux,&type);
        std::transform(text.begin(),text.end(),text.begin(),[](unsigned char c){return std::tolower(c);});
        if (text.find("gain") != std::string::npos || text.find("21496") != std::string::npos)
            std::puts("gain-map");
    }
    heif_item_id id;
    check(heif_context_get_primary_image_ID(ctx,&id));
    bool rotated = heif_item_get_properties_of_type(ctx,id,heif_item_property_type_transform_rotation,nullptr,0) ||
                   heif_item_get_properties_of_type(ctx,id,heif_item_property_type_transform_mirror,nullptr,0);
    auto exif = metadata(handle,rotated);
    heif_color_profile_nclx* nclx=nullptr;
    heif_image_handle_get_nclx_color_profile(handle,&nclx);
    std::unique_ptr<heif_color_profile_nclx, decltype(&heif_nclx_color_profile_free)> profile_owner(nclx,heif_nclx_color_profile_free);

    const int src_depth = heif_image_handle_get_luma_bits_per_pixel(handle);
    heif_image* image=nullptr;
    check(heif_decode_image(handle,&image,heif_colorspace_RGB,src_depth>8 ? heif_chroma_interleaved_RRGGBB_BE : heif_chroma_interleaved_RGB,nullptr));
    std::unique_ptr<heif_image, decltype(&heif_image_release)> image_owner(image,heif_image_release);
    heif_color_profile_nclx* decoded=nullptr;
    heif_image_get_nclx_color_profile(image,&decoded);
    std::unique_ptr<heif_color_profile_nclx, decltype(&heif_nclx_color_profile_free)> decoded_owner(decoded,heif_nclx_color_profile_free);
    const auto* colour = nclx ? nclx : decoded;
    Cicp coding{};
    if (colour) coding = {uint8_t(colour->color_primaries), uint8_t(colour->transfer_characteristics), 0, 1};
    const size_t profile_size = heif_image_handle_get_raw_color_profile_size(handle);
    if (profile_size > 16*1024*1024) throw std::runtime_error("HEIF ICC profile is too large");
    Bytes icc(profile_size);
    if (profile_size) {
        check(heif_image_handle_get_raw_color_profile(handle,icc.data()));
        cmsHPROFILE tag = cmsOpenProfileFromMem(icc.data(),icc.size());
        if (!tag) throw std::runtime_error("Invalid HEIF ICC profile");
        std::unique_ptr<void, decltype(&cmsCloseProfile)> owner(tag,cmsCloseProfile);
        if (cmsGetColorSpace(tag)!=cmsSigRgbData)
            throw std::runtime_error("This HEIF requires an RGB ICC profile.");
        unsigned char cicp[12]{};
        const auto sig = static_cast<cmsTagSignature>(0x63696370); // 'cicp'
        if (cmsReadRawTag(tag,sig,cicp,sizeof(cicp)) == sizeof(cicp))
            coding = {cicp[8],cicp[9],0,1};
    } else if (coding[1] != 16 && coding[1] != 18) icc=make_profile(colour);
    if (coding[1] == 16 || coding[1] == 18) {
        if (coding[0] != 1 && coding[0] != 9 && coding[0] != 12)
            throw std::runtime_error("Unsupported HDR primaries in HEIF: expected Rec.709, Display P3 or Rec.2020.");
        icc.clear(); // RGB samples are still PQ/HLG; the host owns their conversion to scene-linear.
    }
    png_file(output,image,heif_image_get_bits_per_pixel_range(image,heif_channel_interleaved),icc,exif,coding);
}
}

int main(int argc, char** argv) {
    if (argc != 3) return 2;
    try { decode(argv[1],argv[2]); }
    catch (const std::exception& exc) { std::fprintf(stderr,"%s\n",exc.what()); return 1; }
    return 0;
}
