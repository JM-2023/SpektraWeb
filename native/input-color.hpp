// Read PNG's standalone colour declarations when no ICC profile is embedded.
#pragma once
#include <lcms2.h>

namespace png_colour {
using Chromaticities = std::array<double, 8>;

static std::vector<uint8_t> profile(double exponent, const Chromaticities& points) {
    const cmsCIExyY white{points[0], points[1], 1};
    const cmsCIExyYTRIPLE primaries{
        {points[2], points[3], 1}, {points[4], points[5], 1}, {points[6], points[7], 1}
    };
    const double srgb[] = {2.4, 1.0/1.055, .055/1.055, 1.0/12.92, .04045};
    cmsToneCurve* transfer = exponent > 0 ? cmsBuildGamma(nullptr, exponent)
                                         : cmsBuildParametricToneCurve(nullptr, 4, srgb);
    if (!transfer) return {};
    cmsToneCurve* channels[] = {transfer,transfer,transfer};
    cmsHPROFILE rgb = cmsCreateRGBProfile(&white, &primaries, channels);
    cmsFreeToneCurve(transfer);
    if (!rgb) return {};
    cmsUInt32Number size = 0;
    cmsSaveProfileToMem(rgb, nullptr, &size);
    std::vector<uint8_t> data(size);
    if (!size || !cmsSaveProfileToMem(rgb, data.data(), &size)) data.clear();
    cmsCloseProfile(rgb);
    return data;
}

// Scanner and camera LUT profiles need a colour transform, since their A2B
// tables cannot be represented by the host's matrix and three tone curves.
static bool convert_profile(const std::vector<uint8_t>& icc, std::vector<float>& rgb, uint32_t codes) {
    cmsHPROFILE source = cmsOpenProfileFromMem(icc.data(), static_cast<cmsUInt32Number>(icc.size()));
    if (!source) return false;
    auto romm = profile(1, {.3457,.3585, .7347,.2653, .1596,.8404, .0366,.0001});
    cmsHPROFILE target = cmsOpenProfileFromMem(romm.data(), static_cast<cmsUInt32Number>(romm.size()));
    cmsHTRANSFORM transform = target && cmsGetColorSpace(source) == cmsSigRgbData
        ? cmsCreateTransform(source, TYPE_RGB_FLT, target, TYPE_RGB_FLT,
                             INTENT_RELATIVE_COLORIMETRIC, cmsFLAGS_NOOPTIMIZE) : nullptr;
    if (target) cmsCloseProfile(target);
    cmsCloseProfile(source);
    if (!transform) return false;
    if (codes > 1) for (float& v : rgb) v /= float(codes - 1);
    cmsDoTransform(transform, rgb.data(), rgb.data(), static_cast<cmsUInt32Number>(rgb.size()/3));
    cmsDeleteTransform(transform);
    return true;
}
} // namespace png_colour

#include <zlib.h>
#include <stdexcept>

namespace hdr_input {
// FrameDecoder's calibrated ProPhoto rendition of an explicitly tagged PQ or HLG
// primary. Read only the table that belongs to this input; each workspace has
// an independent host and decodes one picture at a time.
static void convert(std::vector<float>& rgb, uint32_t codes, int primaries, int transfer) {
    if (primaries != 1 && primaries != 9 && primaries != 12)
        throw std::runtime_error("Unsupported HDR input primaries");
    const char* root = std::getenv("SPEKTRALAB_HOST_DIR");
    const std::string file = std::string(root ? root : "/opt/spektralab") + "/hdr-input/table-65-" +
        std::to_string(primaries) + "-" + std::to_string(transfer) + ".gz";
    constexpr int side = 65;
    std::vector<uint16_t> table(side * side * side * 3);
    auto stream = gzopen(file.c_str(), "rb");
    if (!stream) throw std::runtime_error("Missing HDR input table");
    const int length = static_cast<int>(table.size() * sizeof(uint16_t));
    const int read = gzread(stream, table.data(), length);
    const int status = gzclose(stream);
    if (read != length || status != Z_OK) throw std::runtime_error("Invalid HDR input table");

    const double factor = (side - 1) / double(std::max(1u, codes - 1));
    constexpr size_t stride[] = {3, 3 * side, 3 * side * side};
    for (size_t pixel = 0; pixel < rgb.size(); pixel += 3) {
        size_t corner = 0;
        std::array<double, 3> fraction;
        for (size_t channel = 0; channel < 3; ++channel) {
            const double at = std::clamp(rgb[pixel + channel] * factor, 0., double(side - 1));
            const int cell = std::min(static_cast<int>(at), side - 2);
            corner += cell * stride[channel];
            fraction[channel] = at - cell;
        }

        // Tetrahedral interpolation follows the diagonal for neutral colours.
        // Across the HDR shoulder, mixing off-axis (saturated) samples would
        // darken a neutral highlight even when both neutral corners are white.
        std::array<size_t, 3> order{0, 1, 2};
        std::sort(order.begin(), order.end(), [&](size_t a, size_t b) { return fraction[a] > fraction[b]; });
        const size_t a = corner + stride[order[0]];
        const size_t b = a + stride[order[1]];
        const size_t c = b + stride[order[2]];
        for (size_t ch = 0; ch < 3; ++ch) {
            const double code = table[corner + ch]
                + fraction[order[0]] * (table[a + ch] - table[corner + ch])
                + fraction[order[1]] * (table[b + ch] - table[a + ch])
                + fraction[order[2]] * (table[c + ch] - table[b + ch]);
            rgb[pixel + ch] = static_cast<float>(code / 63000. - .01);
        }
    }
}
} // namespace hdr_input
