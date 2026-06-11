// Per-frame enlarger rows and the edge of each physical gate, as in PrintLayers.swift.
// Included by the staged native host, which owns each render result's CPU memory.
namespace pair_prints {
constexpr const char* key = "pair_print_layers";
struct Row { const char* name; double lo, hi; };
constexpr Row rows[] = {
    {"print_exposure", 0.05, 20}, {"y_filter_shift", -1, 1},
    {"m_filter_shift", -1, 1}, {"preflash_exposure", 0, 1},
};

// Keep host-only parameters out of the engine's validated wire schema.
Json unpack(const Json& wire, Json& layers) {
    if (!wire.has(key)) return wire;
    const auto& word = wire.at(key);
    if (!word.is_string() || word.as_string().size() > 4096)
        throw HostError{"bad_request", "pair_print_layers must be a short JSON string"};
    Json next = Json::object();
    std::string error;
    if (!word.as_string().empty() &&
        (!Json::parse(word.as_string(), next, error) || !next.is_object()))
        throw HostError{"bad_request", "pair_print_layers must describe the two frames"};
    for (const auto& [side, settings] : next.fields()) {
        if ((side != "first" && side != "second") || !settings.is_object() || settings.fields().size() != 4)
            throw HostError{"bad_request", "each pair print needs four enlarger rows"};
        for (const auto& row : rows) {
            const auto& v = settings.at(row.name);
            if (!v.is_number() || !std::isfinite(v.as_double()) || v.as_double() < row.lo || v.as_double() > row.hi)
                throw HostError{"bad_request", std::string("invalid pair print row: ") + row.name};
        }
    }
    layers = std::move(next);
    Json engine = Json::object();
    for (const auto& [name, value] : wire.fields()) if (name != key) engine.set(name, value);
    return engine;
}

Json reported(const Session& s, Json params) {
    if (!s.pair_layers.fields().empty()) params.set(key, str(s.pair_layers.dump()));
    return params;
}

struct Rect { double x0, y0, x1, y1; };
std::array<Rect, 2> gate_rects(Session& s, bool strip) {
    if (!strip) {
        // Mac uses an 18 x 24 mm hole at a nominal height of 2400 pixels.
        const double advance = std::round(1800 * (18 + s.pair_spacing) / 18);
        const double hole = 1800 / (1800 + advance);
        if (s.pair_turned) return {{{0, 0, 1, hole}, {0, 1 - hole, 1, 1}}};
        return {{{0, 0, hole, 1}, {1 - hole, 0, 1, 1}}};
    }
    char* reply = nullptr;
    spk_status status = spk_overscan_geometry(s.handle, &reply);
    if (status != SPK_OK) engine_fail(status, "pair gates");
    const Json geometry = take_json(reply);
    const auto& gates = geometry.at("gates").items();
    if (!geometry.at("valid").as_bool() || gates.size() != 2)
        throw HostError{"engine_error", "the film strip did not provide both half-frame gates"};
    std::array<Rect, 2> rects;
    for (size_t i = 0; i < 2; ++i) {
        const auto& c = gates[i].items();
        if (c.size() != 8) throw HostError{"engine_error", "invalid half-frame gate corners"};
        Rect box{c[0].as_double(), c[1].as_double(), c[0].as_double(), c[1].as_double()};
        for (size_t n = 2; n < 8; n += 2) {
            box.x0 = std::min(box.x0, c[n].as_double());
            box.x1 = std::max(box.x1, c[n].as_double());
            box.y0 = std::min(box.y0, c[n+1].as_double());
            box.y1 = std::max(box.y1, c[n+1].as_double());
        }
        rects[i] = box;
    }
    const auto& a = rects[0];
    const auto& b = rects[1];
    bool across = std::abs(a.x0 + a.x1 - b.x0 - b.x1) >= std::abs(a.y0 + a.y1 - b.y0 - b.y1);
    if (across ? a.x0 > b.x0 : a.y0 > b.y0) std::swap(rects[0], rects[1]);
    return rects;
}

void cut(spk_result& base, const spk_result& layer, Rect rect) {
    if (base.width != layer.width || base.height != layer.height)
        throw HostError{"engine_error", "the frame's reprint and the film differ in size"};
    const int w = int(base.width), h = int(base.height);
    const double x0 = rect.x0 * w, x1 = rect.x1 * w, y0 = rect.y0 * h, y1 = rect.y1 * h;
    auto coverage = [](double d) { return std::clamp(d / 1.5 + 0.5, 0.0, 1.0); };
    const int begin = std::max(0, int(std::ceil(x0 - 1.25)));
    const int end = std::min(w - 1, int(std::floor(x1 + 0.25)));
    if (end < begin) return;
    std::vector<double> across(end - begin + 1);
    for (int x = begin; x <= end; ++x)
        across[x - begin] = coverage(std::min(x + 0.5 - x0, x1 - x - 0.5));
    const size_t bs = base.row_stride_px ? base.row_stride_px : base.width;
    const size_t ls = layer.row_stride_px ? layer.row_stride_px : layer.width;
    for (int y = std::max(0, int(std::ceil(y0 - 1.25))); y <= std::min(h-1, int(std::floor(y1 + 0.25))); ++y) {
        const double down = coverage(std::min(y + 0.5 - y0, y1 - y - 0.5));
        auto* out = const_cast<uint16_t*>(base.rgba16) + 4 * (size_t(y) * bs + begin);
        const auto* from = layer.rgba16 + 4 * (size_t(y) * ls + begin);
        for (double column : across) {
            const double share = std::min(column, down);
            if (share == 1) std::memcpy(out, from, 8);
            else if (share > 0) for (int k = 0; k < 4; ++k)
                out[k] = uint16_t(std::lround(out[k] + (double(from[k]) - out[k]) * share));
            out += 4;
            from += 4;
        }
    }
}

void set_rows(Session& session, const Json& values) {
    const auto status = spk_set_params(session.handle, values.dump().c_str(), nullptr);
    if (status != SPK_OK) engine_fail(status, "pair print settings");
}

void composite(Session& session, const char* tier, spk_result& base) {
    if (session.pair_spacing == 0 || session.pair_layers.fields().empty()) return;
    char* reply = nullptr;
    auto status = spk_get_params(session.handle, &reply);
    if (status != SPK_OK) engine_fail(status, "pair print defaults");
    const Json current = take_json(reply);
    if (current.at("digital_intermediate").as_bool() || current.at("scan_film").as_bool()) return;
    Json film = Json::object();
    for (const auto& row : rows) film.set(row.name, current.at(row.name));
    auto rects = gate_rects(session, current.at("overscan_active").as_bool());
    try {
        for (size_t position = 0; position < 2; ++position) {
            const bool first = position == (session.pair_swapped ? 1u : 0u);
            const Json& layer = session.pair_layers.at(first ? "first" : "second");
            if (!layer.is_object() || layer.dump() == film.dump()) continue;
            set_rows(session, layer);
            Result result;
            status = spk_reprint(session.handle, tier, &result.r);
            if (status != SPK_OK) engine_fail(status, "half-frame reprint");
            cut(base, result.r, rects[position]);
        }
    } catch (...) {
        set_rows(session, film);
        throw;
    }
    set_rows(session, film);
}
}  // namespace pair_prints
