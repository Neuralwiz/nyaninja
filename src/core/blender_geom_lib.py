"""Domain-agnostic Blender geometry operators for the existing NyaNinja bridge.

Adapted from the verified Linux Blender 4.3.2 reference library general_geom.py.
These operators construct tubes, fused manifolds, ground contact, interlocking
chains, suspended payloads, procedural surfaces and BVH measurements. They do
not encode a tree, creature or other object recipe.
"""
import json
import math
import time

import bmesh
import bpy
from mathutils import Matrix, Vector, noise
from mathutils.bvhtree import BVHTree


def eval_catmull_rom(points, t):
    n = len(points)
    if n == 0:
        return Vector((0.0, 0.0, 0.0))
    if n == 1:
        return points[0].copy()
    if n == 2:
        return points[0].lerp(points[1], max(0.0, min(1.0, t)))
    t = max(0.0, min(1.0, t))
    seg_count = n - 1
    scaled = t * seg_count
    idx = min(int(scaled), seg_count - 1)
    u = scaled - idx
    p0 = points[max(0, idx - 1)]
    p1 = points[idx]
    p2 = points[min(n - 1, idx + 1)]
    p3 = points[min(n - 1, idx + 2)]
    u2 = u * u
    u3 = u2 * u
    return 0.5 * (
        (2.0 * p1)
        + (-p0 + p2) * u
        + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * u2
        + (-p0 + 3.0 * p1 - 3.0 * p2 + p3) * u3
    )


def eval_scalar_spline(values, t):
    n = len(values)
    if n == 0:
        return 0.1
    if n == 1:
        return float(values[0])
    t = max(0.0, min(1.0, t))
    scaled = t * (n - 1)
    idx = min(int(scaled), n - 2)
    u = scaled - idx
    u_s = u * u * (3.0 - 2.0 * u)
    return float(values[idx] * (1.0 - u_s) + values[idx + 1] * u_s)


def compute_parallel_transport_frames(positions):
    n = len(positions)
    tangents = []
    for i in range(n):
        if i == 0:
            tan = positions[1] - positions[0]
        elif i == n - 1:
            tan = positions[-1] - positions[-2]
        else:
            tan = positions[i + 1] - positions[i - 1]
        if tan.length < 1e-8:
            tan = Vector((0.0, 0.0, 1.0))
        else:
            tan = tan.normalized()
        tangents.append(tan)
    ref = Vector((0.0, 0.0, 1.0))
    if abs(tangents[0].dot(ref)) > 0.92:
        ref = Vector((1.0, 0.0, 0.0))
    n0 = tangents[0].cross(ref).normalized()
    b0 = tangents[0].cross(n0).normalized()
    normals = [n0]
    binormals = [b0]
    for i in range(1, n):
        t_prev = tangents[i - 1]
        t_curr = tangents[i]
        axis = t_prev.cross(t_curr)
        if axis.length < 1e-7:
            n_curr = normals[-1].copy()
        else:
            axis.normalize()
            dot = max(-1.0, min(1.0, t_prev.dot(t_curr)))
            angle = math.acos(dot)
            rot = Matrix.Rotation(angle, 3, axis)
            n_curr = (rot @ normals[-1]).normalized()
        n_curr = (n_curr - t_curr * n_curr.dot(t_curr)).normalized()
        b_curr = t_curr.cross(n_curr).normalized()
        normals.append(n_curr)
        binormals.append(b_curr)
    return tangents, normals, binormals


def solve_ground_contact_points(points, radii, z_plane=0.0, embed_fraction=0.35):
    pts = [Vector(p) for p in points]
    if len(pts) < 2:
        return [(p.x, p.y, p.z) for p in pts], None
    end_r = float(radii[-1] if radii else 0.08)
    tan = pts[-1] - pts[-2]
    tz = abs(tan.z) / max(1e-6, tan.length)
    horiz_factor = math.sqrt(max(0.0, 1.0 - tz * tz))
    target_end_z = z_plane + end_r * horiz_factor * (1.0 - embed_fraction) - 0.015 * tz
    pts[-1].z = target_end_z
    if len(pts) >= 3:
        min_penult_z = z_plane + max(0.03, float(radii[-2] if len(radii) > 1 else end_r) * 0.9)
        if pts[-2].z < min_penult_z:
            pts[-2].z = min_penult_z
    target = {
        "x": float(pts[-1].x),
        "y": float(pts[-1].y),
        "z": float(z_plane),
        "radius": float(end_r),
    }
    return [(p.x, p.y, p.z) for p in pts], target


def append_tube_to_bmesh(bm, points, radii, length_segments=16, radial_segments=12,
                         flute_freq=0, flute_amp=0.0, twist_turns=0.0, noise_amp=0.0,
                         noise_scale=1.8, eccentricity=1.0, start_flare=0.0, end_flare=0.0,
                         cap_start=True, cap_end=True):
    ctrl_pts = [Vector(p) for p in points]
    steps = max(4, int(length_segments))
    rad_segs = max(6, int(radial_segments))
    positions = []
    sampled_radii = []
    ts = []
    for i in range(steps + 1):
        t = i / steps
        ts.append(t)
        positions.append(eval_catmull_rom(ctrl_pts, t))
        r = eval_scalar_spline(radii, t)
        if start_flare > 0.0 and t < 0.25:
            f = (1.0 - t / 0.25) ** 2
            r *= 1.0 + start_flare * f
        if end_flare > 0.0 and t > 0.75:
            f = ((t - 0.75) / 0.25) ** 2
            r *= 1.0 + end_flare * f
        sampled_radii.append(max(0.004, r))
    _, normals, binormals = compute_parallel_transport_frames(positions)
    rings = []
    for pos, r, n_vec, b_vec, t in zip(positions, sampled_radii, normals, binormals, ts):
        ring = []
        twist = twist_turns * 2.0 * math.pi * t
        for j in range(rad_segs):
            theta = (2.0 * math.pi * j / rad_segs) + twist
            ca = math.cos(theta)
            sa = math.sin(theta)
            local_r = r
            if flute_freq > 0 and flute_amp > 0.0:
                flute = math.sin(flute_freq * theta + 1.3 * math.sin(t * math.pi * 2.0))
                local_r *= 1.0 + flute_amp * flute
            dir_vec = (n_vec * (ca * eccentricity) + b_vec * sa)
            v_pos = pos + dir_vec * local_r
            if noise_amp > 0.0:
                n_val = noise.noise(v_pos * noise_scale)
                v_pos += dir_vec.normalized() * (n_val * noise_amp * r)
            ring.append(bm.verts.new(v_pos))
        rings.append(ring)
    for i in range(len(rings) - 1):
        r0 = rings[i]
        r1 = rings[i + 1]
        for j in range(rad_segs):
            jn = (j + 1) % rad_segs
            try:
                bm.faces.new((r0[j], r0[jn], r1[jn], r1[j]))
            except ValueError:
                pass
    if cap_start and rings:
        center = bm.verts.new(positions[0])
        r0 = rings[0]
        for j in range(rad_segs):
            jn = (j + 1) % rad_segs
            try:
                bm.faces.new((center, r0[jn], r0[j]))
            except ValueError:
                pass
    if cap_end and rings:
        center = bm.verts.new(positions[-1])
        r_end = rings[-1]
        for j in range(rad_segs):
            jn = (j + 1) % rad_segs
            try:
                bm.faces.new((center, r_end[j], r_end[jn]))
            except ValueError:
                pass


def _mesh_from_bmesh(name, bm):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def _select_only(obj):
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj


def apply_voxel_unify(obj, voxel_size=0.045, smooth_iterations=3, smooth_factor=0.5,
                      clamp_ground_z=None, surface_displace_strength=0.0,
                      surface_displace_scale=0.35, uv_unwrap=True):
    _select_only(obj)
    remesh = obj.modifiers.new(name="ManifoldRemesh", type="REMESH")
    remesh.mode = "VOXEL"
    remesh.voxel_size = max(0.012, min(0.12, float(voxel_size)))
    remesh.adaptivity = 0.0
    if hasattr(remesh, "use_smooth_shade"):
        remesh.use_smooth_shade = True
    bpy.ops.object.modifier_apply(modifier=remesh.name)
    if smooth_iterations > 0:
        smooth = obj.modifiers.new(name="JunctionSmooth", type="SMOOTH")
        smooth.factor = smooth_factor
        smooth.iterations = int(smooth_iterations)
        bpy.ops.object.modifier_apply(modifier=smooth.name)
    if surface_displace_strength > 0.0:
        tex = bpy.data.textures.new(obj.name + "DispTex", type="CLOUDS")
        tex.noise_scale = surface_displace_scale
        tex.noise_depth = 3
        disp = obj.modifiers.new(name="MacroSurface", type="DISPLACE")
        disp.texture = tex
        disp.texture_coords = "OBJECT"
        disp.strength = float(surface_displace_strength)
        disp.mid_level = 0.5
        bpy.ops.object.modifier_apply(modifier=disp.name)
    if clamp_ground_z is not None:
        clamp_mesh_to_ground(obj, float(clamp_ground_z))
    obj = cleanup_micro_specks(obj) or obj
    if uv_unwrap:
        _select_only(obj)
        bpy.ops.object.mode_set(mode="EDIT")
        bpy.ops.mesh.select_all(action="SELECT")
        bpy.ops.uv.smart_project(angle_limit=66.0)
        bpy.ops.object.mode_set(mode="OBJECT")
    for poly in obj.data.polygons:
        poly.use_smooth = True
    return obj


def clamp_mesh_to_ground(obj, z_plane=0.0):
    mesh = obj.data
    matrix = obj.matrix_world
    inverse = matrix.inverted()
    for vertex in mesh.vertices:
        world = matrix @ vertex.co
        if world.z < z_plane:
            world.z = z_plane
            vertex.co = inverse @ world
    mesh.update()


def cleanup_micro_specks(obj, min_verts=12):
    keep_name = obj.name
    _select_only(obj)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.separate(type="LOOSE")
    bpy.ops.object.mode_set(mode="OBJECT")
    pieces = [item for item in bpy.context.selected_objects if item.type == "MESH"]
    if len(pieces) <= 1:
        return obj
    pieces.sort(key=lambda item: len(item.data.vertices), reverse=True)
    keep = pieces[0]
    substantial = []
    for extra in pieces[1:]:
        if extra == keep:
            continue
        if len(extra.data.vertices) < min_verts:
            bpy.data.objects.remove(extra, do_unlink=True)
        else:
            substantial.append(extra)
    keep = bpy.data.objects.get(keep.name) or keep
    if substantial:
        bpy.ops.object.select_all(action="DESELECT")
        keep.select_set(True)
        for extra in substantial:
            current = bpy.data.objects.get(extra.name)
            if current and current.type == "MESH":
                current.select_set(True)
        bpy.context.view_layer.objects.active = keep
        remaining = [item for item in bpy.context.selected_objects if item.type == "MESH"]
        if len(remaining) > 1:
            bpy.ops.object.join()
            keep = bpy.context.active_object
    if keep and keep.name != keep_name:
        keep.name = keep_name
    return keep


def annotate_fused_presence(obj, fused):
    marked = []
    if obj is None or obj.type != "MESH" or not obj.data:
        return [{**item, "present": False} for item in fused]
    verts = [obj.matrix_world @ vertex.co for vertex in obj.data.vertices]
    for item in fused:
        points = item.get("points") if isinstance(item, dict) else None
        radii = item.get("radii") if isinstance(item, dict) else None
        radius = 0.12
        if isinstance(radii, list) and radii:
            radius = max(0.08, max(float(value) for value in radii) * 2.2)
        present = False
        if isinstance(points, list) and verts:
            for point in points:
                if not isinstance(point, (list, tuple)) or len(point) < 3:
                    continue
                target = Vector((float(point[0]), float(point[1]), float(point[2])))
                if any((vertex - target).length <= radius for vertex in verts):
                    present = True
                    break
        marked.append({**item, "present": present})
    return marked


def build_tube_object(name, points, radii, **kwargs):
    bm = bmesh.new()
    append_tube_to_bmesh(bm, points, radii, **kwargs)
    obj = _mesh_from_bmesh(name, bm)
    for poly in obj.data.polygons:
        poly.use_smooth = True
    return obj


def build_loft_object(name, profiles, close_caps=True):
    rings_in = []
    for profile in profiles:
        rings_in.append([Vector(point) for point in profile])
    if len(rings_in) < 2:
        raise ValueError("BLENDER_LOFT_INVALID")
    width = len(rings_in[0])
    if width < 3 or any(len(ring) != width for ring in rings_in):
        raise ValueError("BLENDER_LOFT_INVALID")
    bm = bmesh.new()
    rings = [[bm.verts.new(point) for point in ring] for ring in rings_in]
    for index in range(len(rings) - 1):
        lower, upper = rings[index], rings[index + 1]
        for cursor in range(width):
            nxt = (cursor + 1) % width
            try:
                bm.faces.new((lower[cursor], lower[nxt], upper[nxt], upper[cursor]))
            except ValueError:
                pass
    if close_caps:
        try:
            bm.faces.new(list(reversed(rings[0])))
        except ValueError:
            pass
        try:
            bm.faces.new(rings[-1])
        except ValueError:
            pass
    obj = _mesh_from_bmesh(name, bm)
    for poly in obj.data.polygons:
        poly.use_smooth = True
    return obj


def build_skeleton_object(name, segments, voxel_size=0.045, clamp_ground_z=0.0,
                          surface_displace_strength=0.012):
    bm = bmesh.new()
    fused = []
    for spec in segments:
        points = spec.get("points") or []
        radii = spec.get("radii") or [0.08, 0.05]
        if spec.get("role") == "support_limb":
            points, _target = solve_ground_contact_points(points, radii, z_plane=clamp_ground_z or 0.0)
        append_tube_to_bmesh(
            bm,
            points,
            radii,
            length_segments=int(spec.get("lengthSegments", 16)),
            radial_segments=int(spec.get("radialSegments", 12)),
            flute_freq=int(spec.get("fluteFreq", 0)),
            flute_amp=float(spec.get("fluteAmp", 0.0)),
            twist_turns=float(spec.get("twistTurns", 0.0)),
            noise_amp=float(spec.get("noiseAmp", 0.0)),
            start_flare=float(spec.get("startFlare", 0.0)),
            end_flare=float(spec.get("endFlare", 0.0)),
        )
        fused.append({
            "name": spec.get("name"),
            "semanticId": spec.get("semanticId") or spec.get("name"),
            "role": spec.get("role") or "structural",
            "points": points,
            "radii": radii,
        })
    obj = _mesh_from_bmesh(name, bm)
    obj = apply_voxel_unify(
        obj,
        voxel_size=voxel_size,
        clamp_ground_z=clamp_ground_z,
        surface_displace_strength=surface_displace_strength,
    ) or obj
    obj["fusedParts"] = json.dumps(fused, separators=(",", ":"))
    return obj, fused


def _create_oval_link_bmesh(bm, center, length, width, wire_radius, rotate_z_90,
                            ring_steps=18, tube_steps=8):
    half_straight = max(0.001, (length - width) * 0.5)
    arc_r = width * 0.5
    path = []
    for i in range(ring_steps):
        angle = (i / ring_steps) * 2.0 * math.pi
        ca = math.cos(angle)
        sa = math.sin(angle)
        x = arc_r * ca
        z = (half_straight + arc_r) * sa
        if abs(sa) < 0.7:
            x *= 1.04
        pt = Vector((x, 0.0, z))
        if rotate_z_90:
            pt = Vector((0.0, pt.x, pt.z))
        path.append(center + pt)
    n = len(path)
    rings = []
    for i in range(n):
        p_prev = path[(i - 1) % n]
        p_curr = path[i]
        p_next = path[(i + 1) % n]
        tan = (p_next - p_prev).normalized()
        out_ref = Vector((0.0, 1.0, 0.0)) if not rotate_z_90 else Vector((1.0, 0.0, 0.0))
        norm = tan.cross(out_ref)
        if norm.length < 1e-8:
            norm = Vector((1.0, 0.0, 0.0))
        else:
            norm.normalize()
        binorm = tan.cross(norm).normalized()
        ring = []
        for j in range(tube_steps):
            phi = 2.0 * math.pi * j / tube_steps
            offset = (norm * math.cos(phi) + binorm * math.sin(phi)) * wire_radius
            ring.append(bm.verts.new(p_curr + offset))
        rings.append(ring)
    for i in range(n):
        r0 = rings[i]
        r1 = rings[(i + 1) % n]
        for j in range(tube_steps):
            jn = (j + 1) % tube_steps
            try:
                bm.faces.new((r0[j], r0[jn], r1[jn], r1[j]))
            except ValueError:
                pass


def build_chain_object(name, top_anchor, drop_length, link_length=0.068, link_width=0.036,
                       wire_radius=0.0075, anchor_collar_radius=0.048):
    bm = bmesh.new()
    top_anchor = Vector(top_anchor)
    _create_oval_link_bmesh(
        bm,
        center=top_anchor + Vector((0.0, 0.0, 0.005)),
        length=anchor_collar_radius * 2.0,
        width=anchor_collar_radius * 1.45,
        wire_radius=wire_radius * 1.35,
        rotate_z_90=False,
        ring_steps=16,
        tube_steps=8,
    )
    pitch = max(0.012, link_length - 2.4 * wire_radius)
    usable_drop = max(pitch * 2.0, drop_length - anchor_collar_radius * 0.6)
    link_count = max(3, int(round(usable_drop / pitch)))
    actual_pitch = usable_drop / link_count
    z_start = top_anchor.z - anchor_collar_radius * 0.55
    for idx in range(link_count):
        z_c = z_start - (idx + 0.5) * actual_pitch
        _create_oval_link_bmesh(
            bm,
            center=Vector((top_anchor.x, top_anchor.y, z_c)),
            length=link_length,
            width=link_width,
            wire_radius=wire_radius,
            rotate_z_90=(idx % 2 == 1),
        )
    bottom_pt = Vector((top_anchor.x, top_anchor.y, z_start - link_count * actual_pitch))
    obj = _mesh_from_bmesh(name, bm)
    for poly in obj.data.polygons:
        poly.use_smooth = True
    return obj, bottom_pt, link_count


def attach_chain_to_parent(chain, parent, max_gap=1.6):
    if chain is None or parent is None or chain.type != "MESH" or parent.type != "MESH":
        return chain
    depsgraph = bpy.context.evaluated_depsgraph_get()
    bvh = BVHTree.FromObject(parent, depsgraph)
    corners = [chain.matrix_world @ Vector(corner) for corner in chain.bound_box]
    top = Vector((
        sum(point.x for point in corners) / 8.0,
        sum(point.y for point in corners) / 8.0,
        max(point.z for point in corners),
    ))
    inverse = parent.matrix_world.inverted()
    top_z = max((chain.matrix_world @ vertex.co).z for vertex in chain.data.vertices)
    nearest = 999.0
    surface = None
    for vertex in chain.data.vertices:
        world = chain.matrix_world @ vertex.co
        if world.z < top_z - 0.04:
            continue
        candidate = bvh.find_nearest(inverse @ world)
        if candidate and candidate[0] is not None and candidate[3] is not None and candidate[3] < nearest:
            nearest = candidate[3]
            surface = parent.matrix_world @ candidate[0]
            top = world
    if surface is None or nearest <= 0.012 or nearest > max_gap:
        return chain
    direction = top - surface
    if direction.length < 1e-5:
        return chain
    start = surface + direction.normalized() * 0.004
    end = top - direction.normalized() * 0.004
    stub = build_tube_object(
        chain.name + "Mount",
        [(start.x, start.y, start.z), (end.x, end.y, end.z)],
        [0.016, 0.012],
        length_segments=6,
        radial_segments=8,
    )
    _select_only(chain)
    stub.select_set(True)
    bpy.context.view_layer.objects.active = chain
    bpy.ops.object.join()
    joined = bpy.context.active_object
    joined.name = chain.name
    return joined


def _add_lathe(bm, origin, profile_rz, segs):
    rings = []
    for rad, z in profile_rz:
        ring = []
        for j in range(segs):
            a = 2.0 * math.pi * j / segs
            ring.append(bm.verts.new(Vector((
                origin.x + rad * math.cos(a),
                origin.y + rad * math.sin(a),
                z,
            ))))
        rings.append(ring)
    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for j in range(segs):
            jn = (j + 1) % segs
            try:
                bm.faces.new((r0[j], r0[jn], r1[jn], r1[j]))
            except ValueError:
                pass
    c_top = bm.verts.new(Vector((origin.x, origin.y, profile_rz[0][1])))
    c_bot = bm.verts.new(Vector((origin.x, origin.y, profile_rz[-1][1])))
    for j in range(segs):
        jn = (j + 1) % segs
        try:
            bm.faces.new((c_top, rings[0][j], rings[0][jn]))
            bm.faces.new((c_bot, rings[-1][jn], rings[-1][j]))
        except ValueError:
            pass


def build_suspended_payload(name, hook_point, height=0.28, radius=0.11, sides=6,
                            style="ribbed_enclosure"):
    hook_point = Vector(hook_point)
    h = float(height)
    r = float(radius)
    sides = max(4, int(sides))
    bail_r = 0.026
    cap_height = 0.08
    finial_length = 0.07
    cap_top_z = hook_point.z - bail_r * 1.15
    body_top_z = cap_top_z - cap_height
    body_bot_z = body_top_z - h
    finial_bot_z = body_bot_z - finial_length
    body_mid_z = 0.5 * (body_top_z + body_bot_z)
    objs = {}

    bm_frame = bmesh.new()
    _create_oval_link_bmesh(
        bm_frame,
        center=Vector((hook_point.x, hook_point.y, hook_point.z - bail_r * 0.5)),
        length=bail_r * 2.2,
        width=bail_r * 1.7,
        wire_radius=0.009,
        rotate_z_90=False,
        ring_steps=14,
        tube_steps=8,
    )
    cap_profile = [
        (0.012, cap_top_z + 0.012),
        (r * 0.34, cap_top_z - cap_height * 0.12),
        (r * 0.42, cap_top_z - cap_height * 0.28),
        (r * 0.86, cap_top_z - cap_height * 0.65),
        (r * 1.24, body_top_z + 0.012),
        (r * 1.22, body_top_z - 0.008),
        (r * 0.98, body_top_z - 0.018),
    ]
    _add_lathe(bm_frame, hook_point, cap_profile, sides)
    base_profile = [
        (r * 0.92, body_bot_z + 0.018),
        (r * 1.06, body_bot_z + 0.005),
        (r * 0.98, body_bot_z - 0.018),
        (r * 0.56, body_bot_z - 0.032),
        (r * 0.22, body_bot_z - finial_length * 0.52),
        (r * 0.26, body_bot_z - finial_length * 0.62),
        (0.006, finial_bot_z),
    ]
    _add_lathe(bm_frame, hook_point, base_profile, sides)
    if style != "beacon_weight":
        for j in range(sides):
            a = 2.0 * math.pi * j / sides
            ca, sa = math.cos(a), math.sin(a)
            rib_pts = []
            for k in range(7):
                u = k / 6.0
                z = body_top_z * (1.0 - u) + body_bot_z * u
                bulge = 1.0 + 0.14 * math.sin(u * math.pi)
                rad = r * (0.98 * (1.0 - u) + 0.88 * u) * bulge
                rib_pts.append((hook_point.x + rad * ca, hook_point.y + rad * sa, z))
            append_tube_to_bmesh(bm_frame, rib_pts, [0.01, 0.009, 0.01], length_segments=8, radial_segments=6)
    objs["frame"] = _mesh_from_bmesh(name + "_Frame", bm_frame)

    bm_glass = bmesh.new()
    g_profile = [
        (r * 1.04, body_top_z + 0.004),
        (r * 1.08, body_top_z - h * 0.30),
        (r * 1.06, body_top_z - h * 0.65),
        (r * 0.98, body_bot_z + 0.004),
    ]
    g_rings = []
    for rad, z in g_profile:
        ring = []
        for j in range(sides):
            a = 2.0 * math.pi * j / sides
            ring.append(bm_glass.verts.new(Vector((
                hook_point.x + rad * math.cos(a),
                hook_point.y + rad * math.sin(a),
                z,
            ))))
        g_rings.append(ring)
    for i in range(len(g_rings) - 1):
        r0, r1 = g_rings[i], g_rings[i + 1]
        for j in range(sides):
            jn = (j + 1) % sides
            try:
                bm_glass.faces.new((r0[j], r0[jn], r1[jn], r1[j]))
            except ValueError:
                pass
    objs["glass"] = _mesh_from_bmesh(name + "_Glass", bm_glass)

    bm_core = bmesh.new()
    res = bmesh.ops.create_uvsphere(bm_core, u_segments=12, v_segments=8, radius=1.0)
    core_radius = r * 0.86
    core_height = h * 0.82
    for v in res["verts"]:
        p = v.co.copy()
        taper = 0.65 if p.z > 0 else 1.0
        v.co = Vector((
            hook_point.x + p.x * core_radius * (1.0 - 0.35 * max(0.0, p.z)) * taper,
            hook_point.y + p.y * core_radius * (1.0 - 0.35 * max(0.0, p.z)) * taper,
            body_mid_z + p.z * (core_height * 0.5),
        ))
    objs["core"] = _mesh_from_bmesh(name + "_Core", bm_core)
    for poly in objs["core"].data.polygons:
        poly.use_smooth = True

    light_data = bpy.data.lights.new(name=name + "_Light", type="POINT")
    light_data.energy = 55.0
    light_data.color = (1.0, 0.58, 0.22)
    light_obj = bpy.data.objects.new(name + "_Light", light_data)
    light_obj.location = Vector((hook_point.x, hook_point.y, body_mid_z))
    bpy.context.scene.collection.objects.link(light_obj)
    objs["light"] = light_obj
    objs["hook"] = [hook_point.x, hook_point.y, hook_point.z]
    objs["height"] = h + cap_height + finial_length + bail_r
    return objs


def find_clear_suspension_anchor(parent_obj, desired_anchor, drop_length, payload_radius,
                                 payload_height, min_clearance_m=0.08):
    depsgraph = bpy.context.evaluated_depsgraph_get()
    bvh = BVHTree.FromObject(parent_obj, depsgraph)
    inv_mat = parent_obj.matrix_world.inverted()
    mat = parent_obj.matrix_world
    desired_anchor = Vector(desired_anchor)

    def eval_anchor(pt_world, d_len):
        hit = bvh.find_nearest(inv_mat @ pt_world)
        loc = hit[0] if hit else None
        normal = hit[1] if hit else None
        if loc is None:
            return Vector(pt_world), 0.0
        nearest_w = mat @ loc
        outward = Vector((pt_world.x, pt_world.y, 0.0))
        if outward.length < 1e-4:
            outward = Vector((pt_world.x - nearest_w.x, pt_world.y - nearest_w.y, 0.0))
        if outward.length < 1e-4 and normal is not None:
            world_normal = (mat.to_3x3() @ normal)
            outward = Vector((world_normal.x, world_normal.y, 0.0))
        if outward.length < 1e-4:
            outward = Vector((1.0, 0.0, 0.0))
        outward.normalize()
        # Keep the requested radial station. Snapping to the nearest surface can
        # pull a hanging assembly inward onto the trunk or deck.
        radial = max(Vector((pt_world.x, pt_world.y, 0.0)).length, Vector((nearest_w.x, nearest_w.y, 0.0)).length + 0.04)
        anchor_w = Vector((outward.x * radial, outward.y * radial, pt_world.z))
        surface = bvh.find_nearest(inv_mat @ Vector((nearest_w.x, nearest_w.y, pt_world.z)))
        if surface and surface[0] is not None:
            surface_w = mat @ surface[0]
            anchor_w.z = max(pt_world.z, surface_w.z + 0.01)
        worst_clear = 999.0
        payload_top = anchor_w.z - d_len
        payload_bot = payload_top - payload_height - 0.14
        for z_u in (0.0, 0.25, 0.5, 0.75, 1.0):
            z = payload_top * (1.0 - z_u) + payload_bot * z_u
            for a_i in range(8):
                ang = 2.0 * math.pi * a_i / 8.0
                sample = Vector((
                    anchor_w.x + payload_radius * math.cos(ang),
                    anchor_w.y + payload_radius * math.sin(ang),
                    z,
                ))
                nearest = bvh.find_nearest(inv_mat @ sample)
                dist = nearest[3] if nearest and nearest[3] is not None else 999.0
                if dist < worst_clear:
                    worst_clear = dist
        for z_u in (0.35, 0.65, 0.90):
            z = anchor_w.z - d_len * z_u
            sample = Vector((anchor_w.x, anchor_w.y, z))
            nearest = bvh.find_nearest(inv_mat @ sample)
            dist = nearest[3] if nearest and nearest[3] is not None else 999.0
            if dist - 0.025 < worst_clear:
                worst_clear = dist - 0.025
        return anchor_w, worst_clear

    best_anchor, best_clear = eval_anchor(desired_anchor, drop_length)
    best_drop = drop_length
    if best_clear >= min_clearance_m:
        return best_anchor, best_drop, best_clear
    radial_dir = Vector((desired_anchor.x, desired_anchor.y, 0.0))
    if radial_dir.length < 1e-4:
        radial_dir = Vector((1.0, 0.0, 0.0))
    else:
        radial_dir.normalize()
    tangent_dir = Vector((-radial_dir.y, radial_dir.x, 0.0))
    for dr in (0.08, 0.16, 0.25, 0.35, -0.08):
        for dt in (0.0, 0.12, -0.12, 0.22, -0.22):
            for dd in (0.0, 0.12, -0.10, 0.22):
                cand = desired_anchor + radial_dir * dr + tangent_dir * dt
                d_try = max(0.32, drop_length + dd)
                anc, clr = eval_anchor(cand, d_try)
                if clr > best_clear:
                    best_clear = clr
                    best_anchor = anc
                    best_drop = d_try
                if best_clear >= min_clearance_m:
                    return best_anchor, best_drop, best_clear
    return best_anchor, best_drop, best_clear


def _principled_input(bsdf, names, value):
    for name in names:
        if name in bsdf.inputs:
            bsdf.inputs[name].default_value = value
            return True
    return False


def make_surface_material(name, style="organic_fissured", base_color=(0.62, 0.62, 0.64)):
    mat = bpy.data.materials.get(name) or bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    if style == "emissive_core":
        em = nt.nodes.new("ShaderNodeEmission")
        em.inputs["Color"].default_value = (*base_color, 1.0)
        em.inputs["Strength"].default_value = 18.0
        nt.links.new(em.outputs["Emission"], out.inputs["Surface"])
        return mat
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    tex_coord = nt.nodes.new("ShaderNodeTexCoord")
    noise_n = nt.nodes.new("ShaderNodeTexNoise")
    noise_n.inputs["Scale"].default_value = 8.0 if style == "organic_fissured" else 22.0
    noise_n.inputs["Detail"].default_value = 8.0
    nt.links.new(tex_coord.outputs["Object"], noise_n.inputs["Vector"])
    if style == "transmissive_enclosure":
        _principled_input(bsdf, ("Base Color",), (*base_color, 1.0))
        _principled_input(bsdf, ("Roughness",), 0.22)
        _principled_input(bsdf, ("IOR",), 1.45)
        _principled_input(bsdf, ("Transmission Weight", "Transmission"), 0.78)
        _principled_input(bsdf, ("Emission Color", "Emission"), (*base_color, 1.0))
        _principled_input(bsdf, ("Emission Strength",), 0.6)
        return mat
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    dark = tuple(max(0.0, c * 0.35) for c in base_color)
    light = tuple(min(1.0, c * 1.45) for c in base_color)
    ramp.color_ramp.elements[0].color = (*dark, 1.0)
    ramp.color_ramp.elements[1].color = (*light, 1.0)
    nt.links.new(noise_n.outputs["Fac"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], bsdf.inputs["Base Color"])
    if style == "weathered_metal":
        _principled_input(bsdf, ("Metallic",), 0.88)
        _principled_input(bsdf, ("Roughness",), 0.42)
    else:
        _principled_input(bsdf, ("Metallic",), 0.04)
        _principled_input(bsdf, ("Roughness",), 0.78)
    bump = nt.nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value = 0.45 if style == "organic_fissured" else 0.18
    nt.links.new(noise_n.outputs["Fac"], bump.inputs["Height"])
    nt.links.new(bump.outputs["Normal"], bsdf.inputs["Normal"])
    return mat


def assign_material(obj, material):
    if obj.data.materials:
        obj.data.materials[0] = material
    else:
        obj.data.materials.append(material)


def bake_pbr_for_export(obj, size=256):
    if obj.type != "MESH" or not obj.data.materials:
        return {"baked": False, "reason": "MATERIAL_MISSING"}
    material = obj.data.materials[0]
    if not material or not material.use_nodes:
        return {"baked": False, "reason": "NODES_MISSING"}
    image_name = (obj.name + "_Bake")[:63]
    image = bpy.data.images.get(image_name) or bpy.data.images.new(image_name, width=size, height=size)
    nodes = material.node_tree.nodes
    bake_node = nodes.get("NyaBakeTarget") or nodes.new("ShaderNodeTexImage")
    bake_node.name = "NyaBakeTarget"
    bake_node.image = image
    nodes.active = bake_node
    scene = bpy.context.scene
    previous_engine = scene.render.engine
    try:
        scene.render.engine = "CYCLES"
        scene.cycles.samples = 4
        _select_only(obj)
        if not obj.data.uv_layers:
            bpy.ops.object.mode_set(mode="EDIT")
            bpy.ops.mesh.select_all(action="SELECT")
            bpy.ops.uv.smart_project(angle_limit=66.0)
            bpy.ops.object.mode_set(mode="OBJECT")
        bpy.ops.object.bake(type="DIFFUSE", pass_filter={"COLOR"}, margin=4)
        principled = nodes.get("Principled BSDF")
        if principled and "Base Color" in principled.inputs:
            material.node_tree.links.new(bake_node.outputs["Color"], principled.inputs["Base Color"])
        image.pack()
        return {"baked": True, "image": image.name, "size": size}
    except Exception as error:
        return {"baked": False, "reason": str(error)[:120]}
    finally:
        scene.render.engine = previous_engine


def measure_component_grounding(obj, ground_z=0.0, contact=0.02):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.verts.ensure_lookup_table()
    visited = set()
    reports = []
    matrix = obj.matrix_world
    for vertex in bm.verts:
        if vertex.index in visited:
            continue
        stack = [vertex]
        visited.add(vertex.index)
        min_z = (matrix @ vertex.co).z
        count = 0
        while stack:
            current = stack.pop()
            count += 1
            z_value = (matrix @ current.co).z
            if z_value < min_z:
                min_z = z_value
            for edge in current.link_edges:
                other = edge.other_vert(current)
                if other.index not in visited:
                    visited.add(other.index)
                    stack.append(other)
        grounded = abs(min_z - ground_z) <= contact
        reports.append({
            "vertices": count,
            "min_z_m": round(float(min_z), 4),
            "ground_gap_m": round(float(min_z - ground_z), 4),
            "grounded": grounded,
            "floating": not grounded,
        })
    bm.free()
    return reports


def count_connected_components(obj):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.verts.ensure_lookup_table()
    visited = set()
    components = 0
    for v in bm.verts:
        if v.index in visited:
            continue
        components += 1
        stack = [v]
        visited.add(v.index)
        while stack:
            curr = stack.pop()
            for e in curr.link_edges:
                other = e.other_vert(curr)
                if other.index not in visited:
                    visited.add(other.index)
                    stack.append(other)
    bm.free()
    return components


def mesh_min_distance_to_bvh(obj, target_bvh, target_inv_mat, z_filter_max=None):
    depsgraph = bpy.context.evaluated_depsgraph_get()
    eval_obj = obj.evaluated_get(depsgraph)
    mesh = eval_obj.to_mesh()
    mat = eval_obj.matrix_world
    min_dist = 999.0
    try:
        for v in mesh.vertices:
            w = mat @ v.co
            if z_filter_max is not None and w.z > z_filter_max:
                continue
            hit = target_bvh.find_nearest(target_inv_mat @ w)
            if hit and hit[0] is not None:
                loc, norm, _index, dist = hit
                to_pt = (target_inv_mat @ w) - loc
                signed = dist if to_pt.dot(norm) >= 0.0 else -dist
                if signed < min_dist:
                    min_dist = signed
    finally:
        eval_obj.to_mesh_clear()
    return float(min_dist)


def verify_structure(body_obj, support_targets, suspended_assemblies, ground_z=0.0):
    depsgraph = bpy.context.evaluated_depsgraph_get()
    body_bvh = BVHTree.FromObject(body_obj, depsgraph)
    body_inv = body_obj.matrix_world.inverted()
    body_mat = body_obj.matrix_world
    eval_body = body_obj.evaluated_get(depsgraph)
    body_mesh = eval_body.to_mesh()
    world_verts = [body_mat @ v.co for v in body_mesh.vertices]
    xs = [p.x for p in world_verts] or [0.0]
    ys = [p.y for p in world_verts] or [0.0]
    zs = [p.z for p in world_verts] or [0.0]
    bbox_min = [min(xs), min(ys), min(zs)]
    bbox_max = [max(xs), max(ys), max(zs)]
    size = [bbox_max[i] - bbox_min[i] for i in range(3)]
    uv_layers = len(body_mesh.uv_layers)
    uv_covered = 0.0
    if uv_layers > 0:
        uv_data = body_mesh.uv_layers.active.data
        non_zero = sum(1 for d in uv_data if d.uv.length > 1e-6)
        uv_covered = non_zero / max(1, len(uv_data))
    support_reports = []
    for t in support_targets:
        tx, ty = t["x"], t["y"]
        search_r = max(0.38, t.get("radius", 0.14) * 3.2)
        near_verts = [
            p for p in world_verts
            if math.hypot(p.x - tx, p.y - ty) <= search_r and p.z <= ground_z + 0.35
        ]
        if near_verts:
            min_z = min(p.z for p in near_verts)
            contact_pts = [p for p in near_verts if p.z <= ground_z + 0.03]
            if len(contact_pts) >= 3:
                cxs = [p.x for p in contact_pts]
                cys = [p.y for p in contact_pts]
                footprint_area = (max(cxs) - min(cxs)) * (max(cys) - min(cys)) * 0.78
            else:
                footprint_area = 0.0
            support_reports.append({
                "name": t.get("name"),
                "min_z_m": round(float(min_z), 4),
                "ground_gap_m": round(float(abs(min_z - ground_z)), 4),
                "contact_verts": len(contact_pts),
                "footprint_area_m2": round(float(footprint_area), 4),
                "grounded": abs(min_z - ground_z) <= 0.02 and len(contact_pts) >= 3,
                "footprintIsNotGroundingProof": True,
            })
        else:
            support_reports.append({
                "name": t.get("name"),
                "min_z_m": None,
                "ground_gap_m": None,
                "contact_verts": 0,
                "footprint_area_m2": 0.0,
                "grounded": False,
            })
    eval_body.to_mesh_clear()
    components = count_connected_components(body_obj)
    suspension_reports = []
    for asm in suspended_assemblies:
        anchor_pt = Vector(asm["anchor"])
        chain_obj = asm.get("chain_obj")
        payload_objs = asm.get("payload_objs") or {}
        hit = body_bvh.find_nearest(body_inv @ anchor_pt)
        anchor_dist = hit[3] if hit and hit[3] is not None else 999.0
        payload_clearances = []
        for part_key in ("frame", "glass"):
            if part_key in payload_objs and payload_objs[part_key] is not None:
                payload_clearances.append(mesh_min_distance_to_bvh(payload_objs[part_key], body_bvh, body_inv))
        payload_clearance = min(payload_clearances) if payload_clearances else 999.0
        lower_chain_clearance = 999.0
        if chain_obj is not None:
            lower_chain_clearance = mesh_min_distance_to_bvh(
                chain_obj, body_bvh, body_inv, z_filter_max=anchor_pt.z - 0.16
            )
        suspension_reports.append({
            "name": asm.get("name"),
            "link_count": asm.get("link_count"),
            "anchor_gap_m": round(float(anchor_dist), 4),
            "payload_clearance_m": round(float(payload_clearance), 4),
            "lower_chain_clearance_m": round(float(lower_chain_clearance), 4),
            "anchor_attached": anchor_dist <= 0.12,
            "zero_intersection": payload_clearance >= 0.002 and lower_chain_clearance >= 0.002,
            "clearanceIsNotAttachment": True,
        })
    component_grounding = measure_component_grounding(body_obj, ground_z=ground_z, contact=0.02)
    floating_components = [item for item in component_grounding if item["floating"]]
    all_grounded = (
        (all(s["grounded"] for s in support_reports) if support_reports else True)
        and not floating_components
    )
    all_clear = all(s["zero_intersection"] and s["anchor_attached"] for s in suspension_reports) if suspension_reports else True
    return {
        "body": {
            "name": body_obj.name,
            "bbox_min_m": [round(v, 3) for v in bbox_min],
            "bbox_max_m": [round(v, 3) for v in bbox_max],
            "dimensions_m": [round(v, 3) for v in size],
            "height_m": round(size[2], 3),
            "vertices": len(world_verts),
            "connected_components": components,
            "single_manifold": components == 1,
            "floating_components": len(floating_components),
            "component_grounding": component_grounding,
            "uv_layers": uv_layers,
            "uv_coverage_ratio": round(uv_covered, 4),
        },
        "support_limbs": support_reports,
        "suspended_assemblies": suspension_reports,
        "summary_pass": {
            "single_body_manifold": components == 1,
            "all_supports_grounded": all_grounded,
            "no_floating_components": not floating_components,
            "all_suspensions_attached_and_clear": all_clear,
            "uv_present": uv_layers > 0 and uv_covered > 0.9,
        },
        "clampIsNotGroundingProof": True,
    }


def sdf_sphere(point, center, radius):
    return math.sqrt(sum((point[i] - center[i]) ** 2 for i in range(3))) - radius


def sdf_box(point, center, half_extents):
    qx = abs(point[0] - center[0]) - half_extents[0]
    qy = abs(point[1] - center[1]) - half_extents[1]
    qz = abs(point[2] - center[2]) - half_extents[2]
    outside = math.sqrt(max(qx, 0.0) ** 2 + max(qy, 0.0) ** 2 + max(qz, 0.0) ** 2)
    inside = min(max(qx, max(qy, qz)), 0.0)
    return outside + inside


def sdf_capsule(point, start, end, radius):
    ax, ay, az = start
    bx, by, bz = end
    px, py, pz = point[0] - ax, point[1] - ay, point[2] - az
    dx, dy, dz = bx - ax, by - ay, bz - az
    denom = dx * dx + dy * dy + dz * dz
    t = 0.0 if denom <= 1e-12 else max(0.0, min(1.0, (px * dx + py * dy + pz * dz) / denom))
    return math.sqrt((px - dx * t) ** 2 + (py - dy * t) ** 2 + (pz - dz * t) ** 2) - radius


def sdf_smooth_union(left, right, k):
    if k <= 1e-6:
        return min(left, right)
    h = max(k - abs(left - right), 0.0) / k
    return min(left, right) - h * h * k * 0.25


def sdf_cylinder(point, start, end, radius):
    a, b, p = Vector(start), Vector(end), Vector(point)
    axis = b - a
    length = axis.length
    if length <= 1e-9:
        raise ValueError("BLENDER_SDF_INVALID")
    direction = axis / length
    rel = p - (a + b) * 0.5
    along = rel.dot(direction)
    radial = (rel - direction * along).length - radius
    axial = abs(along) - length * 0.5
    return min(max(radial, axial), 0.0) + math.hypot(max(radial, 0.0), max(axial, 0.0))


def sdf_torus(point, center, major_radius, minor_radius):
    x, y, z = (point[i] - center[i] for i in range(3))
    return math.hypot(math.hypot(x, y) - major_radius, z) - minor_radius


def sdf_ellipsoid(point, center, radii):
    q = [(point[i] - center[i]) / radii[i] for i in range(3)]
    k0 = math.sqrt(sum(v * v for v in q))
    k1 = math.sqrt(sum((q[i] / radii[i]) ** 2 for i in range(3)))
    if k1 <= 1e-12:
        return -min(radii)
    return k0 * (k0 - 1.0) / k1


def sdf_polyline(point, points, radii):
    best = None
    for index in range(len(points) - 1):
        a, b = Vector(points[index]), Vector(points[index + 1])
        segment = b - a
        denom = segment.length_squared
        rel = Vector(point) - a
        t = 0.0 if denom <= 1e-12 else max(0.0, min(1.0, rel.dot(segment) / denom))
        radius = radii[index] + (radii[index + 1] - radii[index]) * t
        value = (rel - segment * t).length - radius
        best = value if best is None else min(best, value)
    return best


def _sdf_primitive(point, spec):
    kind = spec.get("kind")
    if kind == "cylinder":
        return sdf_cylinder(point, spec["start"], spec["end"], float(spec["radius"]))
    if kind == "torus":
        return sdf_torus(point, spec["center"], float(spec["majorRadius"]), float(spec["minorRadius"]))
    if kind == "ellipsoid":
        return sdf_ellipsoid(point, spec["center"], spec["radii"])
    if kind == "polyline":
        return sdf_polyline(point, spec["points"], spec["radii"])
    if kind == "sphere":
        return sdf_sphere(point, spec["center"], float(spec["radius"]))
    if kind == "box":
        return sdf_box(point, spec["center"], spec["halfExtents"])
    if kind == "capsule":
        return sdf_capsule(point, spec["start"], spec["end"], float(spec["radius"]))
    raise ValueError("BLENDER_SDF_INVALID")


def evaluate_sdf(point, primitives, smooth_k=0.08):
    value = None
    for spec in primitives:
        current = _sdf_primitive(point, spec)
        if value is None:
            value = current
            continue
        k = float(spec.get("smoothK", smooth_k))
        mode = spec.get("mode", "union")
        if mode == "subtract":
            value = -sdf_smooth_union(-value, current, k)
        elif mode == "intersect":
            value = -sdf_smooth_union(-value, -current, k)
        else:
            value = sdf_smooth_union(value, current, k)
    return 1.0 if value is None else value


def _sdf_bounds(primitives, pad=0.2):
    mins = [1e9, 1e9, 1e9]
    maxs = [-1e9, -1e9, -1e9]
    for spec in primitives:
        if spec.get("kind") == "sphere":
            center, radius = spec["center"], float(spec["radius"])
            corners = [(center[i] - radius, center[i] + radius) for i in range(3)]
        elif spec.get("kind") == "box":
            center, half = spec["center"], spec["halfExtents"]
            corners = [(center[i] - half[i], center[i] + half[i]) for i in range(3)]
        elif spec.get("kind") == "capsule":
            radius = float(spec["radius"])
            corners = [(min(spec["start"][i], spec["end"][i]) - radius, max(spec["start"][i], spec["end"][i]) + radius) for i in range(3)]
        elif spec.get("kind") == "cylinder":
            radius = float(spec["radius"])
            corners = [(min(spec["start"][i], spec["end"][i]) - radius, max(spec["start"][i], spec["end"][i]) + radius) for i in range(3)]
        elif spec.get("kind") == "torus":
            center, major, minor = spec["center"], float(spec["majorRadius"]), float(spec["minorRadius"])
            half = (major + minor, major + minor, minor)
            corners = [(center[i] - half[i], center[i] + half[i]) for i in range(3)]
        elif spec.get("kind") == "ellipsoid":
            center, radii = spec["center"], spec["radii"]
            corners = [(center[i] - radii[i], center[i] + radii[i]) for i in range(3)]
        elif spec.get("kind") == "polyline":
            radius = max(spec["radii"])
            corners = [(min(p[i] for p in spec["points"]) - radius, max(p[i] for p in spec["points"]) + radius) for i in range(3)]
        else:
            raise ValueError("BLENDER_SDF_INVALID")
        for i in range(3):
            mins[i] = min(mins[i], corners[i][0] - pad)
            maxs[i] = max(maxs[i], corners[i][1] + pad)
    return mins, maxs


def build_sdf_mesh(name, primitives, resolution=24, smooth_k=0.08):
    """Polygonize an implicit union of general SDF primitives. Not an object recipe."""
    if not primitives:
        raise ValueError("BLENDER_SDF_INVALID")
    mins, maxs = _sdf_bounds(primitives)
    return build_field_mesh(name, lambda point: evaluate_sdf(point, primitives, smooth_k), mins, maxs, resolution)


def _sample_signed_field(field_fn, mins, maxs, resolution):
    mins, maxs = [float(v) for v in mins], [float(v) for v in maxs]
    n = int(resolution)
    if len(mins) != 3 or len(maxs) != 3 or not 8 <= n <= 48 or any(not (maxs[i] > mins[i]) for i in range(3)):
        raise ValueError("BLENDER_SDF_INVALID")
    step = [(maxs[i] - mins[i]) / max(1, n - 1) for i in range(3)]
    field = [[[0.0 for _ in range(n)] for _ in range(n)] for _ in range(n)]
    for ix in range(n):
        for iy in range(n):
            for iz in range(n):
                point = (mins[0] + ix * step[0], mins[1] + iy * step[1], mins[2] + iz * step[2])
                value = float(field_fn(point))
                if not math.isfinite(value):
                    raise ValueError("BLENDER_SDF_INVALID")
                field[ix][iy][iz] = value
    return mins, maxs, n, step, field


def _mesh_from_surface(name, verts, faces):
    if len(verts) < 4 or len(faces) < 4:
        raise ValueError("BLENDER_SDF_EMPTY")
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def _edge_point(a, b, va, vb):
    t = 0.5 if abs(vb - va) < 1e-9 else va / (va - vb)
    t = max(0.0, min(1.0, t))
    return tuple(a[i] + (b[i] - a[i]) * t for i in range(3))


def _polygonize_field_mesh(name, field_fn, mins, maxs, resolution=24):
    """Manifold Surface Nets: one vertex per surface component inside a cell."""
    mins, maxs, n, step, field = _sample_signed_field(field_fn, mins, maxs, resolution)
    corners_off = ((0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0), (0, 0, 1), (1, 0, 1), (1, 1, 1), (0, 1, 1))
    cell_edges = ((0, 1), (1, 2), (2, 3), (3, 0), (4, 5), (5, 6), (6, 7), (7, 4), (0, 4), (1, 5), (2, 6), (3, 7))
    cell_faces = ((0, 1, 2, 3), (4, 5, 6, 7), (0, 1, 5, 4), (3, 2, 6, 7), (0, 3, 7, 4), (1, 2, 6, 5))
    edge_index = {tuple(sorted(pair)): index for index, pair in enumerate(cell_edges)}
    verts = []
    crossing_owner = {}

    def corner_pos(ix, iy, iz, dx, dy, dz):
        return (mins[0] + (ix + dx) * step[0], mins[1] + (iy + dy) * step[1], mins[2] + (iz + dz) * step[2])

    for ix in range(n - 1):
        for iy in range(n - 1):
            for iz in range(n - 1):
                values = [field[ix + dx][iy + dy][iz + dz] for dx, dy, dz in corners_off]
                positions = [corner_pos(ix, iy, iz, dx, dy, dz) for dx, dy, dz in corners_off]
                crossings = {}
                for edge_i, (a, b) in enumerate(cell_edges):
                    if (values[a] < 0) != (values[b] < 0):
                        crossings[edge_i] = _edge_point(positions[a], positions[b], values[a], values[b])
                if not crossings:
                    continue
                parent = {edge_i: edge_i for edge_i in crossings}

                def find(item):
                    while parent[item] != item:
                        parent[item] = parent[parent[item]]
                        item = parent[item]
                    return item

                def union(left, right):
                    root_left, root_right = find(left), find(right)
                    if root_left != root_right:
                        parent[root_right] = root_left

                for face in cell_faces:
                    face_edges = []
                    for index in range(4):
                        edge_i = edge_index[tuple(sorted((face[index], face[(index + 1) % 4])))]
                        if edge_i in crossings:
                            face_edges.append(edge_i)
                    if len(face_edges) == 2:
                        union(face_edges[0], face_edges[1])
                    elif len(face_edges) == 4:
                        union(face_edges[0], face_edges[1])
                        union(face_edges[2], face_edges[3])
                clusters = {}
                for edge_i in crossings:
                    clusters.setdefault(find(edge_i), []).append(edge_i)
                for members in clusters.values():
                    points = [crossings[edge_i] for edge_i in members]
                    point = tuple(sum(item[axis] for item in points) / len(points) for axis in range(3))
                    vertex_id = len(verts)
                    verts.append(point)
                    for edge_i in members:
                        crossing_owner[(ix, iy, iz, edge_i)] = vertex_id

    faces = []

    def owner(cell, local_edge):
        if not (0 <= cell[0] < n - 1 and 0 <= cell[1] < n - 1 and 0 <= cell[2] < n - 1):
            return None
        return crossing_owner.get((cell[0], cell[1], cell[2], local_edge))

    def emit(quad, flip):
        if any(item is None for item in quad) or len(set(quad)) < 3:
            return
        faces.append(list(reversed(quad)) if flip else list(quad))

    for ix in range(n - 1):
        for iy in range(n):
            for iz in range(n):
                if (field[ix][iy][iz] < 0) != (field[ix + 1][iy][iz] < 0):
                    emit((
                        owner((ix, iy - 1, iz - 1), 6),
                        owner((ix, iy, iz - 1), 4),
                        owner((ix, iy, iz), 0),
                        owner((ix, iy - 1, iz), 2),
                    ), field[ix][iy][iz] >= 0)
    for ix in range(n):
        for iy in range(n - 1):
            for iz in range(n):
                if (field[ix][iy][iz] < 0) != (field[ix][iy + 1][iz] < 0):
                    emit((
                        owner((ix - 1, iy, iz - 1), 5),
                        owner((ix, iy, iz - 1), 7),
                        owner((ix, iy, iz), 3),
                        owner((ix - 1, iy, iz), 1),
                    ), field[ix][iy][iz] < 0)
    for ix in range(n):
        for iy in range(n):
            for iz in range(n - 1):
                if (field[ix][iy][iz] < 0) != (field[ix][iy][iz + 1] < 0):
                    emit((
                        owner((ix - 1, iy - 1, iz), 10),
                        owner((ix, iy - 1, iz), 11),
                        owner((ix, iy, iz), 8),
                        owner((ix - 1, iy, iz), 9),
                    ), field[ix][iy][iz] >= 0)
    return _mesh_from_surface(name, verts, faces)


def _polygonize_marching_tetrahedra(name, field_fn, mins, maxs, resolution=24):
    """Fallback polygonizer. Each cube is split into six tetrahedra."""
    mins, maxs, n, step, field = _sample_signed_field(field_fn, mins, maxs, resolution)
    corners_off = ((0, 0, 0), (1, 0, 0), (1, 1, 0), (0, 1, 0), (0, 0, 1), (1, 0, 1), (1, 1, 1), (0, 1, 1))
    tets = ((0, 1, 2, 6), (0, 2, 3, 6), (0, 3, 7, 6), (0, 7, 4, 6), (0, 4, 5, 6), (0, 5, 1, 6))
    verts = []
    faces = []
    edge_vert = {}

    def grid_id(ix, iy, iz):
        return (ix * n + iy) * n + iz

    def grid_point(index):
        iz = index % n
        rest = index // n
        iy = rest % n
        ix = rest // n
        return (mins[0] + ix * step[0], mins[1] + iy * step[1], mins[2] + iz * step[2])

    def vert_on(left, right, value_left, value_right):
        key = (left, right) if left < right else (right, left)
        if key in edge_vert:
            return edge_vert[key]
        if left < right:
            point = _edge_point(grid_point(left), grid_point(right), value_left, value_right)
        else:
            point = _edge_point(grid_point(right), grid_point(left), value_right, value_left)
        edge_vert[key] = len(verts)
        verts.append(point)
        return edge_vert[key]

    for ix in range(n - 1):
        for iy in range(n - 1):
            for iz in range(n - 1):
                ids = [grid_id(ix + dx, iy + dy, iz + dz) for dx, dy, dz in corners_off]
                values = [field[ix + dx][iy + dy][iz + dz] for dx, dy, dz in corners_off]
                for tet in tets:
                    inside = [index for index in tet if values[index] < 0]
                    outside = [index for index in tet if values[index] >= 0]
                    if not inside or not outside:
                        continue
                    if len(inside) == 1 or len(outside) == 1:
                        lone = inside[0] if len(inside) == 1 else outside[0]
                        triangle = [vert_on(ids[lone], ids[other], values[lone], values[other]) for other in tet if other != lone]
                        faces.append(triangle if values[lone] < 0 else list(reversed(triangle)))
                    else:
                        a, b = inside
                        c, d = outside
                        faces.append([
                            vert_on(ids[a], ids[c], values[a], values[c]),
                            vert_on(ids[b], ids[c], values[b], values[c]),
                            vert_on(ids[b], ids[d], values[b], values[d]),
                            vert_on(ids[a], ids[d], values[a], values[d]),
                        ])
    return _mesh_from_surface(name, verts, faces)


def _project_to_isosurface(field_fn, point, steps=6):
    current = [float(point[0]), float(point[1]), float(point[2])]
    epsilon = 1e-4
    for _ in range(steps):
        value = float(field_fn(current))
        if not math.isfinite(value) or abs(value) <= 1e-5:
            break
        gradient = []
        for axis in range(3):
            shifted = current[:]
            shifted[axis] += epsilon
            sample = float(field_fn(shifted))
            gradient.append((sample - value) / epsilon if math.isfinite(sample) else 0.0)
        length2 = sum(component * component for component in gradient)
        if length2 <= 1e-12:
            break
        current = [current[axis] - value * gradient[axis] / length2 for axis in range(3)]
    return tuple(current)


def refine_field_mesh_locally(obj, field_fn, max_residual):
    """Subdivide only faces whose centroid is off the isosurface; keep the rest."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.faces.ensure_lookup_table()
    marked = []
    for face in bm.faces:
        center = face.calc_center_median()
        residual = abs(float(field_fn((center.x, center.y, center.z))))
        if math.isfinite(residual) and residual > max_residual:
            marked.append(face)
    refined = 0
    if marked:
        edges = list({edge for face in marked for edge in face.edges})
        before = {vert.index for vert in bm.verts}
        bmesh.ops.subdivide_edges(bm, edges=edges, cuts=1, use_grid_fill=True)
        bm.verts.ensure_lookup_table()
        for vert in bm.verts:
            if vert.index in before:
                continue
            projected = _project_to_isosurface(field_fn, (vert.co.x, vert.co.y, vert.co.z))
            vert.co = Vector(projected)
            refined += 1
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()
    return {"refinedFaces": len(marked), "projectedVertices": refined}


def _mesh_candidate_score(report, components_ceiling, elapsed_ms, method):
    closed = 1 if report.get("closed") is True else 0
    non_manifold = int(report.get("nonManifoldEdges") or 0)
    components = int(report.get("components") or 0)
    fragmented = 1 if components_ceiling and components > components_ceiling else 0
    faces = int(report.get("faces") or 0)
    method_penalty = 0 if method == "manifold_surface_nets" else 1
    return (closed, -non_manifold, -fragmented, -faces, -method_penalty, -elapsed_ms)


def build_field_mesh(name, field_fn, mins, maxs, resolution=24):
    """Polygonize a signed field and keep the measured candidate with the best topology."""
    requested = int(resolution)
    if not 8 <= requested <= 48:
        raise ValueError("BLENDER_SDF_INVALID")
    started = time.time()
    measured = []
    requested_components = None

    def run_trial(method, candidate, polygonize, label):
        t0 = time.time()
        obj = polygonize(label, field_fn, mins, maxs, candidate)
        report = analyze_topology(obj)
        elapsed_ms = int((time.time() - t0) * 1000)
        measured.append({
            "method": method,
            "resolution": candidate,
            "closed": report.get("closed") is True,
            "nonManifoldEdges": report.get("nonManifoldEdges"),
            "components": report.get("components"),
            "faces": report.get("faces"),
            "vertices": report.get("vertices"),
            "elapsedMs": elapsed_ms,
        })
        return obj, report, elapsed_ms

    obj, report, elapsed_ms = run_trial("manifold_surface_nets", requested, _polygonize_field_mesh, name)
    requested_components = int(report.get("components") or 0)
    best = (obj, report, elapsed_ms, "manifold_surface_nets", requested)
    if report.get("closed") is not True:
        alternatives = []
        for delta in (4, 8, 12, 16, -4, -8):
            alt = requested + delta
            if 8 <= alt <= 48:
                alternatives.append(("manifold_surface_nets", alt, _polygonize_field_mesh))
        alternatives.append(("marching_tetrahedra", requested, _polygonize_marching_tetrahedra))
        for method, candidate, polygonize in alternatives:
            trial, trial_report, trial_elapsed = run_trial(method, candidate, polygonize, name + "Trial")
            ceiling = requested_components or int(trial_report.get("components") or 0)
            if _mesh_candidate_score(trial_report, ceiling, trial_elapsed, method) > _mesh_candidate_score(best[1], ceiling, best[2], best[3]):
                bpy.data.objects.remove(best[0], do_unlink=True)
                best = (trial, trial_report, trial_elapsed, method, candidate)
            else:
                bpy.data.objects.remove(trial, do_unlink=True)
    winner, winner_report, _, method, used = best
    if winner.name != name:
        winner.name = name
        if winner.data:
            winner.data.name = name
    span = max(float(maxs[i]) - float(mins[i]) for i in range(3))
    residual = max(0.012, 0.35 * span / max(1, used - 1))
    backup = winner.data.copy()
    refinement = refine_field_mesh_locally(winner, field_fn, residual)
    refined_report = analyze_topology(winner)
    if winner_report.get("closed") is True and refined_report.get("closed") is not True:
        winner.data = backup
        refinement = {"refinedFaces": 0, "projectedVertices": 0}
    else:
        bpy.data.meshes.remove(backup)
    winner["nyaninjaRequestedResolution"] = requested
    winner["nyaninjaMeshingResolution"] = used
    winner["nyaninjaMesher"] = method
    winner["nyaninjaRefinedFaces"] = int(refinement["refinedFaces"])
    winner["nyaninjaMeshCandidates"] = json.dumps(measured, separators=(",", ":"))
    winner["nyaninjaMeshElapsedMs"] = int((time.time() - started) * 1000)
    return winner


def build_mesh(name, vertices, faces):
    """Create a mesh from explicit vertices and faces, for example a computed surface."""
    if not 3 <= len(vertices) <= 20000 or not 1 <= len(faces) <= 40000:
        raise ValueError("BLENDER_MESH_INVALID")
    points = [tuple(float(c) for c in v) for v in vertices]
    if any(len(v) != 3 or not all(math.isfinite(c) for c in v) for v in points):
        raise ValueError("BLENDER_MESH_INVALID")
    polygons = [tuple(int(i) for i in f) for f in faces]
    if any(len(f) < 3 or len(set(f)) != len(f) or min(f) < 0 or max(f) >= len(points) for f in polygons):
        raise ValueError("BLENDER_MESH_INVALID")
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(points, [], polygons)
    mesh.validate()
    mesh.update()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def analyze_topology(obj):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.transform(obj.matrix_world)
    boundary = sum(1 for e in bm.edges if e.is_boundary)
    non_manifold = sum(1 for e in bm.edges if not e.is_manifold)
    loose = sum(1 for v in bm.verts if not v.link_edges)
    degenerate = sum(1 for f in bm.faces if f.calc_area() <= 1e-10)
    inconsistent = sum(1 for e in bm.edges if e.is_manifold and not e.is_contiguous)
    area = sum(f.calc_area() for f in bm.faces)
    closed = bool(bm.faces) and non_manifold == 0
    volume = bm.calc_volume(signed=True) if closed else None
    report = {
        "name": obj.name,
        "vertices": len(bm.verts),
        "edges": len(bm.edges),
        "faces": len(bm.faces),
        "boundaryEdges": boundary,
        "nonManifoldEdges": non_manifold,
        "looseVertices": loose,
        "degenerateFaces": degenerate,
        "inconsistentNormalEdges": inconsistent,
        "closed": closed,
        "surfaceArea": round(area, 6),
        "signedVolume": None if volume is None else round(volume, 6),
        "normalsOutward": None if volume is None else volume > 0,
    }
    bm.free()
    report["components"] = count_connected_components(obj)
    return report


def _world_bvh(obj):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.transform(obj.matrix_world)
    tree = BVHTree.FromBMesh(bm)
    points = [v.co.copy() for v in bm.verts]
    bm.free()
    return tree, points


def surface_deviation(points, obj):
    tree, _ = _world_bvh(obj)
    step = max(1, len(points) // 2000)
    worst = 0.0
    for point in points[::step]:
        hit = tree.find_nearest(point)
        if not hit or hit[3] is None:
            return math.inf
        worst = max(worst, hit[3])
    return worst


def simplify_mesh(obj, ratio, max_deviation=None):
    """Reduce face count; restore the original mesh when deviation exceeds the limit."""
    if obj.data.shape_keys:
        raise ValueError("BLENDER_SIMPLIFY_SHAPE_KEYS_UNSUPPORTED")
    _, original_points = _world_bvh(obj)
    backup = obj.data.copy()
    before = len(obj.data.polygons)
    modifier = obj.modifiers.new("Simplify", "DECIMATE")
    modifier.ratio = ratio
    _select_only(obj)
    try:
        bpy.ops.object.modifier_apply(modifier=modifier.name)
    except RuntimeError:
        obj.modifiers.remove(modifier)
        bpy.data.meshes.remove(backup)
        raise ValueError("BLENDER_SIMPLIFY_FAILED")
    deviation = surface_deviation(original_points, obj)
    accepted = math.isfinite(deviation) and (max_deviation is None or deviation <= max_deviation)
    if accepted:
        bpy.data.meshes.remove(backup)
    else:
        reduced = obj.data
        obj.data = backup
        bpy.data.meshes.remove(reduced)
    return {"name": obj.name, "accepted": accepted, "facesBefore": before, "facesAfter": len(obj.data.polygons),
            "maxDeviation": round(deviation, 6) if math.isfinite(deviation) else None}


def deform_region(obj, center, radius, offset):
    """Move vertices inside a world-space sphere with smooth falloff."""
    center, offset = Vector(center), Vector(offset)
    to_world = obj.matrix_world
    to_local = to_world.inverted()
    moved = 0
    for vertex in obj.data.vertices:
        world = to_world @ vertex.co
        distance = (world - center).length
        if distance >= radius:
            continue
        t = 1.0 - distance / radius
        weight = t * t * (3.0 - 2.0 * t)
        vertex.co = to_local @ (world + offset * weight)
        moved += 1
    obj.data.update()
    return {"name": obj.name, "movedVertices": moved}


def repair_mesh(obj, merge_distance=0.0001, fill_holes=True):
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=merge_distance)
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=merge_distance)
    loose = [v for v in bm.verts if not v.link_faces]
    if loose:
        bmesh.ops.delete(bm, geom=loose, context="VERTS")
    if fill_holes:
        boundary = [e for e in bm.edges if e.is_boundary]
        if boundary:
            bmesh.ops.holes_fill(bm, edges=boundary, sides=0)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()
    return analyze_topology(obj)
