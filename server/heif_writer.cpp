// Encode the upstream writer's tagged 8-bit RGB print as HEVC in HEIF.
// Keep libpng's samples as supplied; the native host has already transformed them.
#include <libheif/heif.h>
#include <png.h>

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

namespace {
void check(heif_error error) {
    if (error.code != heif_error_Ok) throw std::runtime_error(error.message);
}
using Bytes = std::vector<unsigned char>;

struct Print {
    heif_image* image = nullptr;
    int width = 0, height = 0;
    Bytes profile, exif;
    ~Print() { if (image) heif_image_release(image); }
};
struct PngReader {
    FILE* file;
    png_structp png = nullptr;
    png_infop info = nullptr;
    explicit PngReader(const char* path) : file(std::fopen(path, "rb")) {}
    ~PngReader() {
        if (png) png_destroy_read_struct(&png, info ? &info : nullptr, nullptr);
        if (file) std::fclose(file);
    }
};

void read_print(const char* path, Print& print) {
    PngReader src(path);
    if (!src.file) throw std::runtime_error("Cannot open the native RGB print");
    src.png = png_create_read_struct(PNG_LIBPNG_VER_STRING, nullptr, nullptr, nullptr);
    if (!src.png) throw std::bad_alloc();
    src.info = png_create_info_struct(src.png);
    if (!src.info) throw std::bad_alloc();
    if (setjmp(png_jmpbuf(src.png))) throw std::runtime_error("Invalid native PNG");
    png_init_io(src.png, src.file);
    png_read_info(src.png, src.info);
    if (png_get_color_type(src.png, src.info) != PNG_COLOR_TYPE_RGB ||
        png_get_bit_depth(src.png, src.info) != 8)
        throw std::runtime_error("Expected an 8-bit RGB print");
    print.width = static_cast<int>(png_get_image_width(src.png, src.info));
    print.height = static_cast<int>(png_get_image_height(src.png, src.info));
    check(heif_image_create(print.width, print.height, heif_colorspace_RGB, heif_chroma_interleaved_RGB, &print.image));
    check(heif_image_add_plane(print.image, heif_channel_interleaved, print.width, print.height, 8));
    int stride = 0;
    auto* plane = heif_image_get_plane(print.image, heif_channel_interleaved, &stride);
    if (!plane || stride < print.width * 3) throw std::runtime_error("Invalid RGB plane");
    for (int y = 0; y < print.height; ++y)
        png_read_row(src.png, plane + static_cast<size_t>(y) * stride, nullptr);
    png_read_end(src.png, src.info);
    char* profile_name = nullptr;
    int compression = 0;
    png_bytep bytes = nullptr;
    png_uint_32 size = 0;
    if (!png_get_iCCP(src.png, src.info, &profile_name, &compression, &bytes, &size) || !size)
        throw std::runtime_error("Native RGB print is missing its required ICC profile");
    print.profile.assign(bytes, bytes + size);
    check(heif_image_set_raw_color_profile(print.image, "prof", bytes, size));
    if (png_get_eXIf_1(src.png, src.info, &size, &bytes) && size)
        print.exif.assign(bytes, bytes + size);
}

using Context = std::unique_ptr<heif_context, decltype(&heif_context_free)>;
using Handle = std::unique_ptr<heif_image_handle, decltype(&heif_image_handle_release)>;

void verify(const char* path, const Print& print) {
    Context ctx(heif_context_alloc(), heif_context_free);
    if (!ctx) throw std::bad_alloc();
    check(heif_context_read_from_file(ctx.get(), path, nullptr));
    heif_image_handle* raw = nullptr;
    check(heif_context_get_primary_image_handle(ctx.get(), &raw));
    Handle primary(raw, heif_image_handle_release);
    if (heif_image_handle_get_width(raw) != print.width || heif_image_handle_get_height(raw) != print.height ||
        heif_image_handle_get_luma_bits_per_pixel(raw) != 8)
        throw std::runtime_error("HEIF readback dimensions or depth differ");
    Bytes profile(heif_image_handle_get_raw_color_profile_size(raw));
    if (profile.size() != print.profile.size()) throw std::runtime_error("HEIF ICC profile size differs");
    check(heif_image_handle_get_raw_color_profile(raw, profile.data()));
    if (profile != print.profile) throw std::runtime_error("HEIF ICC profile differs");
    if (!print.exif.empty()) {
        heif_item_id item;
        if (heif_image_handle_get_list_of_metadata_block_IDs(raw, "Exif", &item, 1) != 1)
            throw std::runtime_error("Missing HEIF EXIF");
        Bytes exif(heif_image_handle_get_metadata_size(raw, item));
        check(heif_image_handle_get_metadata(raw, item, exif.data()));
        // ISO/IEC 23008-12 stores a four-byte TIFF offset before the Exif data.
        if (exif.size() != print.exif.size() + 4 ||
            !std::equal(print.exif.begin(), print.exif.end(), exif.begin() + 4))
            throw std::runtime_error("HEIF EXIF differs");
    }
}

void encode(const char* source, const char* destination, int quality) {
    Print print;
    read_print(source, print);
    Context ctx(heif_context_alloc(), heif_context_free);
    if (!ctx) throw std::bad_alloc();
    heif_encoder* raw_encoder = nullptr;
    check(heif_context_get_encoder_for_format(ctx.get(), heif_compression_HEVC, &raw_encoder));
    std::unique_ptr<heif_encoder, decltype(&heif_encoder_release)> encoder(raw_encoder, heif_encoder_release);
    check(heif_encoder_set_lossy_quality(encoder.get(), quality));
    heif_image_handle* raw = nullptr;
    check(heif_context_encode_image(ctx.get(), print.image, encoder.get(), nullptr, &raw));
    Handle primary(raw, heif_image_handle_release);
    if (!print.exif.empty())
        check(heif_context_add_exif_metadata(ctx.get(), raw, print.exif.data(), static_cast<int>(print.exif.size())));
    check(heif_context_write_to_file(ctx.get(), destination));
    verify(destination, print);
}
} // namespace

int main(int argc, char** argv) {
    if (argc != 4) return 2;
    try {
        int quality = std::stoi(argv[3]);
        if (quality < 1 || quality > 100) throw std::invalid_argument("HEIF quality must be 1 to 100");
        encode(argv[1], argv[2], quality);
    } catch (const std::exception& exc) {
        std::fprintf(stderr, "%s\n", exc.what());
        return 1;
    }
    return 0;
}
