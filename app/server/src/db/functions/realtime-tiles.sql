CREATE OR REPLACE FUNCTION realtime_tiles(
    z integer, x integer, y integer
)
RETURNS bytea AS
$$
WITH
    bounds AS (
        SELECT
            ST_TileEnvelope(z, x, y) AS geom,
            ST_TileEnvelope(
                z,
                x,
                y,
                margin => (mvt_buffer()::double precision / mvt_extent()::double precision)
            ) AS query_geom
    ),
    tolerances AS (
        SELECT CASE
            WHEN z <= 4 THEN 20000
            WHEN z <= 6 THEN 8000
            WHEN z <= 8 THEN 3000
            WHEN z <= 10 THEN 1000
            ELSE 0
        END AS metres
    ),
    isolines_base AS (
        SELECT
            i.line_type,
            ST_AsMVTGeom(
                ST_SimplifyVW(i.geometry, tolerances.metres),
                bounds.geom,
                extent => mvt_extent(),
                buffer => mvt_buffer()
            ) AS geom,
            i.value,
            (EXTRACT(EPOCH FROM i.start_time) * 1000)::bigint AS start_time,
            (EXTRACT(EPOCH FROM i.expiry_time) * 1000)::bigint AS expiry_time
        FROM isolines AS i
        CROSS JOIN bounds
        CROSS JOIN tolerances
        WHERE i.line_type IN ('mslp', 'tt')
            AND i.geometry && bounds.query_geom
            AND i.start_time >= NOW() - INTERVAL '3.5 hours'
    ),
    mslp_layer AS (
        SELECT geom, value, start_time, expiry_time
        FROM isolines_base
        WHERE line_type = 'mslp'
    ),
    tt_layer AS (
        SELECT geom, value, start_time, expiry_time
        FROM isolines_base
        WHERE line_type = 'tt'
    ),
    mslp_extrema_layer AS (
        SELECT
            ST_AsMVTGeom(
                e.geometry,
                bounds.geom,
                extent => mvt_extent(),
                buffer => mvt_buffer()
            ) AS geom,
            (EXTRACT(EPOCH FROM e.start_time) * 1000)::bigint AS start_time,
            (EXTRACT(EPOCH FROM e.expiry_time) * 1000)::bigint AS expiry_time,
            e.value,
            e.kind
        FROM mslp_extrema AS e
        CROSS JOIN bounds
        WHERE e.geometry && bounds.query_geom
    ),
    metars_layer AS (
        SELECT
            ST_AsMVTGeom(
                m.geometry,
                bounds.geom,
                extent => mvt_extent(),
                buffer => mvt_buffer()
            ) AS geom,
            m.site_id,
            m.station_priority,
            m.wind_dir,
            m.wind_spd,
            m.wind_gst,
            m.station_type,
            m.ob_type,
            m.ceiling,
            m.raw_text,
            m.vis,
            m.wx_string,
            m.tt,
            m.td,
            m.mslp,
            m.category,
            m.time_string,
            (EXTRACT(EPOCH FROM m.valid_time) * 1000)::bigint AS start_time,
            (EXTRACT(EPOCH FROM m.expiry_time) * 1000)::bigint AS expiry_time,
            'site'::text AS "dataType"
        FROM metars_temporal AS m
        CROSS JOIN bounds
        JOIN stations AS s ON s.site_id = m.site_id
        WHERE s.min_zoom <= z
            AND m.geometry && bounds.query_geom
    ),
    clustered_strikes AS (
        SELECT
            lc.start_time,
            lc.expiry_time,
            (dumped).geom AS geometry
        FROM lightning_clustered AS lc
        CROSS JOIN LATERAL ST_DumpPoints(lc.geometry) AS dumped
        CROSS JOIN bounds
        WHERE z >= 2
            AND z <= 8
            AND lc.zoom_level = z
            AND (dumped).geom && bounds.query_geom
            AND lc.start_time >= NOW() - INTERVAL '4 hours'
    ),
    raw_strikes AS (
        SELECT
            l.start_time,
            l.expiry_time,
            (dumped).geom AS geometry
        FROM lightning AS l
        CROSS JOIN LATERAL ST_DumpPoints(l.geometry) AS dumped
        CROSS JOIN bounds
        WHERE z > 8
            AND (dumped).geom && bounds.query_geom
            AND l.start_time >= NOW() - INTERVAL '4 hours'
    ),
    lightning_features AS (
        SELECT
            ST_PointOnSurface(geometry) AS geometry,
            start_time,
            expiry_time
        FROM clustered_strikes
        UNION ALL
        SELECT geometry, start_time, expiry_time
        FROM raw_strikes
    ),
    lightning_layer AS (
        SELECT
            ST_AsMVTGeom(
                lf.geometry,
                bounds.geom,
                extent => mvt_extent(),
                buffer => mvt_buffer()
            ) AS geom,
            (EXTRACT(EPOCH FROM lf.start_time) * 1000)::bigint AS start_time,
            (EXTRACT(EPOCH FROM lf.expiry_time) * 1000)::bigint AS expiry_time
        FROM lightning_features AS lf
        CROSS JOIN bounds
        WHERE lf.geometry && bounds.query_geom
    ),
    volcano_codes_layer AS (
        SELECT
            ST_AsMVTGeom(
                vc.geometry,
                bounds.geom,
                extent => mvt_extent(),
                buffer => mvt_buffer()
            ) AS geom,
            vc.name,
            vc.alert_level,
            vc.colour
        FROM volcano_codes AS vc
        CROSS JOIN bounds
        WHERE vc.geometry && bounds.query_geom
    ),
    volcano_fv_message_times AS (
        SELECT
            message_times.id,
            message_times.volcano_name,
            message_times.datetime,
            LEAD(
                message_times.datetime,
                1,
                message_times.datetime + INTERVAL '12 hours'
            ) OVER (
                PARTITION BY message_times.volcano_name
                ORDER BY message_times.datetime
            ) AS expiry_time
        FROM (
            SELECT DISTINCT fv.id, fv.volcano_name, fv.datetime
            FROM volcano_fv_message_geometries AS fv
        ) AS message_times
    ),
    volcano_fv_message_geometries_layer AS (
        SELECT
            ST_AsMVTGeom(
                fv.geometry,
                bounds.geom,
                extent => mvt_extent(),
                buffer => mvt_buffer()
            ) AS geom,
            fv.volcano_name,
            fv.valid_time_string,
            fv.fl_base,
            fv.fl_top,
            fv.geo_index,
            (EXTRACT(EPOCH FROM fv.datetime) * 1000)::bigint AS start_time,
            (EXTRACT(EPOCH FROM message_times.expiry_time) * 1000)::bigint AS expiry_time
        FROM volcano_fv_message_geometries AS fv
        JOIN volcano_fv_message_times AS message_times
            ON message_times.id = fv.id
            AND message_times.volcano_name = fv.volcano_name
            AND message_times.datetime = fv.datetime
        CROSS JOIN bounds
        WHERE fv.geometry && bounds.query_geom
    )
SELECT
    (SELECT ST_AsMVT(t, 'mslp', mvt_extent(), 'geom') FROM mslp_layer AS t) ||
    (SELECT ST_AsMVT(t, 'tt', mvt_extent(), 'geom') FROM tt_layer AS t) ||
    (SELECT ST_AsMVT(t, 'mslp_extrema', mvt_extent(), 'geom') FROM mslp_extrema_layer AS t) ||
    (SELECT ST_AsMVT(t, 'metars', mvt_extent(), 'geom') FROM metars_layer AS t) ||
    (SELECT ST_AsMVT(t, 'lightning', mvt_extent(), 'geom') FROM lightning_layer AS t) ||
    (SELECT ST_AsMVT(t, 'volcano_codes', mvt_extent(), 'geom') FROM volcano_codes_layer AS t) ||
    (SELECT ST_AsMVT(t, 'volcano_fv_message_geometries', mvt_extent(), 'geom') FROM volcano_fv_message_geometries_layer AS t)
    AS tile;
$$
LANGUAGE sql STABLE PARALLEL SAFE;
