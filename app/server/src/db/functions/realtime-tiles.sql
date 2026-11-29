CREATE OR REPLACE FUNCTION realtime_interpolated_clip() RETURNS geometry AS
$$
    SELECT
        ST_Transform(
            ST_SetSRID(
                ST_GeomFromGeoJSON('{
                  "type": "Polygon",
                  "coordinates": [[
                    [-125, 85],
                    [-45, 85],
                    [-40, 45],
                    [-62, 32.5],
                    [-80, 24],
                    [-98, 25],
                    [-110, 30],
                    [-125, 33],
                    [-130, 46],
                    [-145, 50],
                    [-179, 49],
                    [-179, 72],
                    [-125, 85]
                  ]]
                }'),
                4326
            ),
            3857
        )
$$
LANGUAGE sql IMMUTABLE PARALLEL SAFE;

CREATE OR REPLACE FUNCTION realtime_pirep_sigwx_clip() RETURNS geometry AS
$$
    SELECT
        ST_Transform(
            ST_SetSRID(
                ST_GeomFromGeoJSON('{
                  "type": "Polygon",
                  "coordinates": [[
                    [-125,85],
                    [-45,85],
                    [-40,45],
                    [-60,35],
                    [-72.5,38],
                    [-88,38],
                    [-95,45],
                    [-130,45],
                    [-145,49],
                    [-179,49],
                    [-179,72],
                    [-125,85]
                  ]]
                }'),
                4326
            ),
            3857
        )
$$
LANGUAGE sql IMMUTABLE PARALLEL SAFE;

CREATE OR REPLACE FUNCTION realtime_tiles(
    z integer, x integer, y integer
)
RETURNS bytea AS
$$
WITH
    interpolated_clip AS (
        SELECT realtime_interpolated_clip() AS geom
    ),
    pirep_sigwx_clip AS (
        SELECT realtime_pirep_sigwx_clip() AS geom
    ),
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
        SELECT
            CASE
                WHEN z <= 1 THEN 1000000000::double precision
                ELSE 1000000000::double precision / power(2::double precision, z::double precision)
            END AS metres
    ),
    realtime_extrema_positions_layer AS (
        SELECT
            ST_AsMVTGeom(
                rep.geometry,
                bounds.geom,
                extent => mvt_extent(),
                buffer => mvt_buffer()
            ) AS geom,
            (EXTRACT(EPOCH FROM rep."startTime") * 1000)::bigint AS "startTime",
            (EXTRACT(EPOCH FROM rep."expiryTime") * 1000)::bigint AS "expiryTime",
            rep.value,
            rep.kind
        FROM realtime_extrema_positions AS rep
        CROSS JOIN bounds
        CROSS JOIN interpolated_clip
        WHERE rep.geometry && bounds.query_geom
            AND rep.geometry && interpolated_clip.geom
            AND ST_Intersects(rep.geometry, interpolated_clip.geom)
    ),
    realtime_isolines_base AS (
        SELECT
            rti."lineType",
            ST_AsMVTGeom(
                ST_SimplifyVW(
                    ST_Intersection(rti.geometry, interpolated_clip.geom),
                    tolerances.metres
                ),
                bounds.geom,
                extent => mvt_extent(),
                buffer => mvt_buffer()
            ) AS geom,
            rti.value,
            (EXTRACT(EPOCH FROM rti."startTime") * 1000)::bigint AS "startTime",
            (
                EXTRACT(
                    EPOCH FROM LEAD(
                        rti."startTime",
                        1,
                        rti."startTime" + INTERVAL '30 minutes'
                    ) OVER (
                        PARTITION BY rti."lineType", rti.value
                        ORDER BY rti."startTime"
                    )
                ) * 1000
            )::bigint AS "expiryTime"
        FROM realtime_isolines AS rti
        CROSS JOIN bounds
        CROSS JOIN interpolated_clip
        CROSS JOIN tolerances
        WHERE rti."lineType" IN ('isobars', 'isotherms', 'isodrosotherms')
            AND rti.geometry && bounds.query_geom
            AND rti.geometry && interpolated_clip.geom
            AND ST_Intersects(rti.geometry, interpolated_clip.geom)
            AND rti."startTime" >= NOW() - INTERVAL '3.5 hours'
    ),
    isobars_layer AS (
        SELECT
            geom,
            value,
            "startTime",
            "expiryTime"
        FROM realtime_isolines_base AS rti
        WHERE rti."lineType" = 'isobars'
    ),
    isotherms_layer AS (
        SELECT
            geom,
            value,
            "startTime",
            "expiryTime"
        FROM realtime_isolines_base AS rti
        WHERE rti."lineType" = 'isotherms'
    ),
    isodrosotherms_layer AS (
        SELECT
            geom,
            value,
            "startTime",
            "expiryTime"
        FROM realtime_isolines_base AS rti
        WHERE rti."lineType" = 'isodrosotherms'
    ),
    nswob_layer AS (
        SELECT
            ST_AsMVTGeom(
                pv.geometry,
                bounds.geom,
                extent => mvt_extent(),
                buffer => mvt_buffer()
            ) AS geom,
            pv."stationId" AS "siteId",
            pv."windDir",
            pv."windSpd",
            pv."windGst",
            pv."obType",
            pv."stationType",
            pv."timeString",
            pv.tt,
            pv.td,
            pv.mslp,
            pv.ceiling,
            pv.visibility,
            pv.cat,
            pv.wx,
            pv."stationPriority",
            (EXTRACT(EPOCH FROM pv."validTime") * 1000)::bigint AS "startTime",
            (EXTRACT(EPOCH FROM pv."expiryTime") * 1000)::bigint AS "expiryTime",
            'site'::text AS "dataType"
        FROM plot_view AS pv
        CROSS JOIN bounds
        JOIN "stationVisibility" AS sv
            ON sv."siteId" = pv."stationId"
        WHERE sv."minZoom" <= z
            AND pv.geometry && bounds.query_geom
            AND (
                (
                    pv."stationType" NOT LIKE '%BUOY'
                    AND pv."stationType" <> 'SHIP'
                )
                OR ST_Y(pv.geometry) >= 4439106.787250583
            )
    ),
    sigWx_layer AS (
        SELECT
            ns."siteId",
            ns."startTime",
            ns."expiryTime",
            ns."stationType",
            ns."stationPriority",
            ns."dataType",
            ns.geom
        FROM nswob_layer AS ns
        WHERE ns."windSpd" > 25
            OR ns."windGst" >= 35
            OR ns.visibility <= 0.25
            OR ns.wx ILIKE ANY (
                ARRAY['%TS%', '%+SN%', '%+RA%', '%FZDZ%', '%FC%', '%FZRA%', '%PL%']::text[]
            )
    ),
    clustered_strikes AS (
        SELECT
            lc."validTime" AS start_time,
            lc."validTime" + INTERVAL '20 minute' AS expiry_time,
            (dumped).geom AS geometry
        FROM "lightningClustered" AS lc
        CROSS JOIN LATERAL ST_DumpPoints(lc.geometry) AS dumped
        CROSS JOIN bounds
        WHERE z >= 2
            AND z <= 8
            AND lc."zoomLevel" = z
            AND (dumped).geom && bounds.query_geom
            AND lc."validTime" >= NOW() - INTERVAL '4 hours'
    ),
    raw_strikes AS (
        SELECT
            l."validTime" AS start_time,
            l."validTime" + INTERVAL '20 minute' AS expiry_time,
            (dumped).geom AS geometry
        FROM lightning AS l
        CROSS JOIN bounds
        CROSS JOIN LATERAL ST_DumpPoints(l.geometry) AS dumped
        WHERE z > 8
            AND (dumped).geom && bounds.query_geom
            AND l."validTime" >= NOW() - INTERVAL '4 hours'
    ),
    lightning_features AS (
        SELECT
            ST_PointOnSurface(clustered_strikes.geometry) AS geometry,
            clustered_strikes.start_time,
            clustered_strikes.expiry_time
        FROM clustered_strikes

        UNION ALL

        SELECT
            raw_strikes.geometry,
            raw_strikes.start_time,
            raw_strikes.expiry_time
        FROM raw_strikes
    ),
    lightning_layer AS (
        SELECT
            ST_AsMVTGeom(
                lightning_features.geometry,
                bounds.geom,
                extent => mvt_extent(),
                buffer => mvt_buffer()
            ) AS geom,
            (EXTRACT(EPOCH FROM lightning_features.start_time) * 1000)::bigint AS "startTime",
            (EXTRACT(EPOCH FROM lightning_features.expiry_time) * 1000)::bigint AS "expiryTime"
        FROM lightning_features
        CROSS JOIN bounds
        WHERE lightning_features.geometry && bounds.query_geom
    ),
    pireps_layer (
        geom,
        id,
        "groupIds",
        "startTime",
        "expiryTime",
        "timeString",
        "issuingOffice",
        "reportType",
        "rawText",
        ws,
        sky,
        "aircraftType",
        fir,
        "flightLevel",
        icing,
        turbulence,
        "wakeTurbClass",
        severity,
        point_count,
        clustered,
        "dataType"
    ) AS (
        SELECT
            ST_AsMVTGeom(
                p.geometry,
                bounds.geom,
                extent => mvt_extent(),
                buffer => mvt_buffer()
            ) AS geom,
            p.id,
            NULL::text AS "groupIds",
            (EXTRACT(EPOCH FROM p."validTime") * 1000)::bigint AS "startTime",
            (EXTRACT(EPOCH FROM (p."validTime" + INTERVAL '90 minutes')) * 1000)::bigint AS "expiryTime",
            TO_CHAR(p."validTime", 'HH24:MI') AS "timeString",
            p."issuingOffice",
            p."reportType",
            p."rawText",
            p.ws,
            p.sky,
            p."aircraftType",
            p.fir,
            p."flightLevel",
            p.icing,
            p.turbulence,
            p."wakeTurbClass",
            CASE
                WHEN p."reportType" = 'urgent' THEN 3
                WHEN p.ws = TRUE THEN 3
                WHEN p.icing = 'SEV' OR p.turbulence = 'SEV' THEN 3
                WHEN p.icing = 'MOD' OR p.turbulence = 'MOD' THEN 2
                WHEN p.icing = 'LGT' OR p.turbulence = 'LGT' THEN 1
                WHEN p.icing IS NULL AND p.turbulence IS NULL THEN 0
            END::integer AS severity,
            1::integer AS point_count,
            FALSE AS clustered,
            'pirep'::text AS "dataType"
        FROM pireps AS p
        CROSS JOIN bounds
        WHERE z > 8
            AND p.geometry && bounds.query_geom
            AND p."validTime" >= NOW() - INTERVAL '4 hours'

        UNION ALL

        SELECT
            ST_AsMVTGeom(
                pa.geometry,
                bounds.geom,
                extent => mvt_extent(),
                buffer => mvt_buffer()
            ) AS geom,
            pa.id,
            pa."groupIds",
            (EXTRACT(EPOCH FROM pa."startTime") * 1000)::bigint AS "startTime",
            (EXTRACT(EPOCH FROM pa."expiryTime") * 1000)::bigint AS "expiryTime",
            pa."timeString",
            pa."issuingOffice",
            pa."reportType",
            pa."rawText",
            pa.ws,
            pa.sky,
            pa."aircraftType",
            pa.fir,
            pa."flightLevel",
            pa.icing,
            pa.turbulence,
            pa."wakeTurbClass",
            pa.severity::integer AS severity,
            pa."pointCount" AS point_count,
            pa.clustered,
            pa."dataType"
        FROM "pirepsAligned" AS pa
        CROSS JOIN bounds
        CROSS JOIN pirep_sigwx_clip
        WHERE z <= 8
            AND pa.geometry && bounds.query_geom
            AND ST_Intersects(pa.geometry, pirep_sigwx_clip.geom)
            AND pa."startTime" >= NOW() - INTERVAL '4 hours'
            AND pa."zoomLevel" = z
    ),
    volcano_fv_message_times AS (
        SELECT
            message_times.id,
            message_times.volcano_name,
            message_times.datetime,
            LEAD(
                message_times.datetime,
                1,
                message_times.datetime + INTERVAL '24 hours'
            ) OVER (
                PARTITION BY message_times.volcano_name
                ORDER BY message_times.datetime
            ) AS expiry_time
        FROM (
            SELECT DISTINCT
                fv.id,
                fv.volcano_name,
                fv.datetime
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
    )

SELECT
    (SELECT ST_AsMVT(t, 'isobars', mvt_extent(), 'geom') FROM isobars_layer AS t) ||
    (SELECT ST_AsMVT(t, 'isotherms', mvt_extent(), 'geom') FROM isotherms_layer AS t) ||
    (SELECT ST_AsMVT(t, 'isodrosotherms', mvt_extent(), 'geom') FROM isodrosotherms_layer AS t) ||
    (SELECT ST_AsMVT(t, 'sigWx', mvt_extent(), 'geom') FROM sigWx_layer AS t) ||
    (SELECT ST_AsMVT(t, 'realtime_extrema_positions', mvt_extent(), 'geom') FROM realtime_extrema_positions_layer AS t) ||
    (SELECT ST_AsMVT(t, 'nswob', mvt_extent(), 'geom') FROM nswob_layer AS t) ||
    (SELECT ST_AsMVT(t, 'lightning', mvt_extent(), 'geom') FROM lightning_layer AS t) ||
    (SELECT ST_AsMVT(t, 'pireps', mvt_extent(), 'geom') FROM pireps_layer AS t) ||
    (SELECT ST_AsMVT(t, 'volcano_codes', mvt_extent(), 'geom') FROM volcano_codes_layer AS t) ||
    (SELECT ST_AsMVT(t, 'volcano_fv_message_geometries', mvt_extent(), 'geom') FROM volcano_fv_message_geometries_layer AS t)
    AS tile;
$$
LANGUAGE sql STABLE PARALLEL SAFE;