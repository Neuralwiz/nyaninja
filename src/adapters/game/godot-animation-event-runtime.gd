extends Node3D
## Reads GLB clip extras.events and drives hitbox, damage, SFX and VFX.
## Godot import does not keep those extras, so this runtime parses the GLB bytes.

var case_name := "positive"
var glb_path := "res://candidate.glb"
var player: AnimationPlayer
var hitbox: Area3D
var hurtbox: Area3D
var audio: AudioStreamPlayer
var vfx: GPUParticles3D
var clips := {}
var fired := {}
var cycle := 0
var hp := 40
var damage_dealt := 0
var sfx_consumed := 0
var vfx_consumed := 0
var hitbox_active := false
var hit_applied := false
var overlapping := false
var saw_overlap := false
var interrupted := false
var finished := false
var frames := 0
var step := 1.0 / 60.0
var speed := 1.0
var target_offset := Vector3.ZERO
var previous_time := -1.0
var current_clip := ""
var web_runtime := false
var awaiting_input := false
var input_started := false
var saw_hitbox_active := false
var saw_hitbox_deactivated := false

func _ready() -> void:
	web_runtime = OS.has_feature("web")
	case_name = OS.get_environment("NYANINJA_EVENT_CASE")
	if case_name == "":
		case_name = "positive"
	if case_name == "lowfps":
		step = 0.25
	if case_name == "speed":
		speed = 2.0
	if case_name == "miss":
		target_offset = Vector3(8, 0, 0)
	clips = read_glb_events(glb_path)
	if clips.is_empty():
		clips = read_exported_events("res://candidate.events.json")
	_build_stage()
	var packed = load(glb_path)
	if packed == null:
		_finish(false, "GLB_LOAD_FAILED")
		return
	var model = packed.instantiate()
	add_child(model)
	player = model.find_child("AnimationPlayer", true, false)
	if player == null:
		_finish(false, "ANIMATION_PLAYER_MISSING")
		return
	var names = player.get_animation_list()
	if names.is_empty():
		_finish(false, "ANIMATION_CLIP_MISSING")
		return
	var clip_name = "Attack" if player.has_animation("Attack") else names[0]
	if clips.get(clip_name, {}).get("loop", false) and player.has_animation(clip_name):
		player.get_animation(clip_name).loop_mode = Animation.LOOP_LINEAR
	current_clip = clip_name
	previous_time = -1.0
	if web_runtime:
		awaiting_input = true
		_publish_web_state()
		return
	_start_clip(clip_name)

func _unhandled_input(event: InputEvent) -> void:
	if not awaiting_input:
		return
	var pressed := false
	if event is InputEventKey and event.pressed and not event.echo:
		pressed = event.keycode == KEY_SPACE or event.keycode == KEY_ENTER
	elif event is InputEventMouseButton and event.pressed:
		pressed = true
	if not pressed:
		return
	awaiting_input = false
	input_started = true
	_start_clip(current_clip if current_clip != "" else "Attack")
	_publish_web_state()

func _start_clip(clip_name: String) -> void:
	if player == null:
		return
	player.play(clip_name)
	player.speed_scale = 1.0
	current_clip = clip_name
	previous_time = -1.0
	_sample_events()

func _physics_process(_delta: float) -> void:
	if player == null:
		return
	if web_runtime:
		_publish_web_state()
	if finished or awaiting_input:
		return
	frames += 1
	if case_name == "interrupt" and player.current_animation_position >= 0.08 and not interrupted:
		player.stop()
		interrupted = true
		_set_hitbox(false)
	if case_name == "transition" and player.current_animation_position >= 0.22 and player.current_animation != "Idle":
		if player.has_animation("Idle"):
			player.play("Idle")
			cycle = 0
			fired.clear()
			_set_hitbox(false)
	if interrupted:
		_report_if_done()
		return
	var duration := player.current_animation_length
	var bound = clips.get(player.current_animation, {"loop": false})
	if bound.get("loop", false) and duration > 0.0 and player.current_animation_position + step * speed >= duration:
		_fire_range(player.current_animation, clips.get(player.current_animation, {"events": []}), previous_time, duration)
		cycle += 1
		_set_hitbox(false)
		previous_time = -1.0
		player.seek(0.0, true)
	else:
		player.advance(step * speed)
	if player.current_animation != current_clip:
		current_clip = player.current_animation
		previous_time = -1.0
		cycle = 0
		fired.clear()
		_set_hitbox(false)
	_sample_events()
	_resolve_combat()
	if hitbox_active:
		saw_hitbox_active = true
	elif saw_hitbox_active:
		saw_hitbox_deactivated = true
	if web_runtime:
		_publish_web_state()
	_report_if_done()

func _report_if_done() -> void:
	if finished:
		return
	var now := player.current_animation_position if player and player.current_animation != "" else 0.0
	if case_name == "interrupt" and interrupted and frames >= 8:
		_report()
	elif case_name == "transition" and player.current_animation == "Idle" and frames >= 8:
		_report()
	elif case_name == "loop" and cycle >= 1 and damage_dealt >= 20:
		_report()
	elif case_name == "loop" and frames >= 120:
		_report()
	elif case_name == "lowfps" and damage_dealt >= 10 and sfx_consumed >= 1 and vfx_consumed >= 1:
		_report()
	elif case_name != "loop" and case_name != "lowfps" and (now >= 0.36 or frames >= 80):
		_report()

func read_exported_events(path: String) -> Dictionary:
	if not FileAccess.file_exists(path):
		return {}
	var parsed = JSON.parse_string(FileAccess.get_file_as_string(path))
	return parsed if typeof(parsed) == TYPE_DICTIONARY else {}

func read_glb_events(path: String) -> Dictionary:
	var file := FileAccess.open(path, FileAccess.READ)
	if file == null:
		return {}
	var data := file.get_buffer(file.get_length())
	if data.size() < 20:
		return {}
	var json_len := data.decode_u32(12)
	if 20 + json_len > data.size():
		return {}
	var parsed = JSON.parse_string(data.slice(20, 20 + json_len).get_string_from_utf8())
	if typeof(parsed) != TYPE_DICTIONARY:
		return {}
	var out := {}
	for clip in parsed.get("animations", []):
		if typeof(clip) != TYPE_DICTIONARY:
			continue
		var extras = clip.get("extras", {})
		var events := []
		if typeof(extras) == TYPE_DICTIONARY:
			for item in extras.get("events", []):
				if typeof(item) != TYPE_DICTIONARY:
					continue
				var event_name := str(item.get("name", ""))
				var event_time := float(item.get("time", -1))
				if event_name == "" or event_time < 0.0:
					continue
				events.append({"name": event_name.substr(0, 32), "time": event_time})
		out[str(clip.get("name", ""))] = {
			"events": events,
			"loop": typeof(extras) == TYPE_DICTIONARY and extras.get("loop", false) == true
		}
	return out

func _build_stage() -> void:
	hitbox = Area3D.new()
	hitbox.name = "Hitbox"
	hitbox.monitoring = false
	hitbox.monitorable = true
	var hit_shape := CollisionShape3D.new()
	var hit_sphere := SphereShape3D.new()
	hit_sphere.radius = 0.8
	hit_shape.shape = hit_sphere
	hitbox.add_child(hit_shape)
	add_child(hitbox)

	hurtbox = Area3D.new()
	hurtbox.name = "Hurtbox"
	hurtbox.monitoring = true
	hurtbox.monitorable = true
	hurtbox.position = target_offset
	var hurt_shape := CollisionShape3D.new()
	var hurt_sphere := SphereShape3D.new()
	hurt_sphere.radius = 0.6
	hurt_shape.shape = hurt_sphere
	hurtbox.add_child(hurt_shape)
	add_child(hurtbox)

	audio = AudioStreamPlayer.new()
	audio.name = "Sfx"
	var stream := AudioStreamWAV.new()
	stream.format = AudioStreamWAV.FORMAT_8_BITS
	stream.mix_rate = 8000
	stream.data = PackedByteArray([128, 160, 128, 96, 128])
	audio.stream = stream
	add_child(audio)

	vfx = GPUParticles3D.new()
	vfx.name = "Vfx"
	vfx.emitting = false
	vfx.amount = 8
	vfx.lifetime = 0.3
	add_child(vfx)

func _sample_events() -> void:
	var clip_name := player.current_animation
	var bound = clips.get(clip_name, {"events": [], "loop": false})
	var now := player.current_animation_position
	var duration := player.current_animation_length
	if player.has_animation(clip_name) and bound.get("loop", false):
		player.get_animation(clip_name).loop_mode = Animation.LOOP_LINEAR
	if bound.get("loop", false) and duration > 0.0 and previous_time >= 0.0 and now + 0.0001 < previous_time:
		_fire_range(clip_name, bound, previous_time, duration)
		cycle += 1
		_set_hitbox(false)
		previous_time = -1.0
	_fire_range(clip_name, bound, previous_time, now)
	previous_time = now

func _fire_range(clip_name: String, bound: Dictionary, previous: float, now: float) -> void:
	var events: Array = bound.get("events", [])
	var order := []
	for i in events.size():
		order.append(i)
	order.sort_custom(func(a, b): return float(events[a].time) < float(events[b].time))
	for i in order:
		var event = events[i]
		var key := "%s:%d:%d:%s" % [clip_name, cycle, i, event.name]
		if fired.has(key):
			continue
		var crossed := false
		if previous < 0.0 and float(event.time) == 0.0 and now >= 0.0:
			crossed = true
		elif float(event.time) > previous and float(event.time) <= now + 0.0001:
			crossed = true
		if not crossed:
			continue
		fired[key] = true
		_apply_event(str(event.name))
		_resolve_combat()

func _apply_event(event_name: String) -> void:
	if event_name == "hit" or event_name == "attack" or event_name == "strike":
		_set_hitbox(true)
		hit_applied = false
		_consume_sfx("hit")
		_consume_vfx()
	elif event_name == "hit_end" or event_name == "recover" or event_name == "attack_end":
		_set_hitbox(false)
	elif event_name == "sfx":
		_consume_sfx("sfx")
	elif event_name == "vfx":
		_consume_vfx()

func _set_hitbox(active: bool) -> void:
	hitbox_active = active
	hitbox.monitoring = active
	if not active:
		hit_applied = false

func _consume_sfx(kind: String) -> void:
	audio.play()
	sfx_consumed += 1
	audio.set_meta("last_sfx", kind)

func _consume_vfx() -> void:
	vfx.emitting = true
	vfx.restart()
	vfx_consumed += 1

func _resolve_combat() -> void:
	overlapping = false
	if not hitbox_active:
		return
	hitbox.force_update_transform()
	hurtbox.force_update_transform()
	for area in hitbox.get_overlapping_areas():
		if area == hurtbox:
			overlapping = true
			break
	if not overlapping:
		var space := get_world_3d().direct_space_state
		var query := PhysicsShapeQueryParameters3D.new()
		var shape := SphereShape3D.new()
		shape.radius = 0.8
		query.shape = shape
		query.transform = hitbox.global_transform
		query.collide_with_areas = true
		query.collide_with_bodies = false
		for hit in space.intersect_shape(query, 8):
			if hit.get("collider") == hurtbox:
				overlapping = true
				break
	if overlapping and not hit_applied:
		hp = max(0, hp - 10)
		damage_dealt += 10
		hit_applied = true
		saw_overlap = true

func _report() -> void:
	var events_present := false
	for clip_name in clips.keys():
		if clips[clip_name].get("events", []).size() > 0:
			events_present = true
	var expect_damage := case_name == "positive" or case_name == "loop" or case_name == "speed" or case_name == "lowfps"
	var ok := player != null and player.get_animation_list().size() > 0
	if expect_damage:
		ok = ok and events_present and damage_dealt >= 10 and hp <= 30 and sfx_consumed >= 1 and vfx_consumed >= 1 and saw_overlap
	if case_name == "loop":
		ok = ok and cycle >= 1 and damage_dealt >= 20 and hp <= 20
	elif case_name == "no_events":
		ok = ok and not events_present and damage_dealt == 0 and hp == 40 and sfx_consumed == 0 and vfx_consumed == 0
	elif case_name == "miss":
		ok = ok and events_present and damage_dealt == 0 and hp == 40 and sfx_consumed >= 1
	elif case_name == "interrupt":
		ok = ok and interrupted and damage_dealt == 0 and hp == 40 and not hitbox_active
	elif case_name == "transition":
		ok = ok and player.current_animation == "Idle" and not hitbox_active
	_finish(ok, "ok" if ok else "GAMEPLAY_ASSERT_FAILED")

func _receipt(ok: bool, reason: String) -> Dictionary:
	return {
		"schema": "nyaninja/godot-animation-event-gameplay/v1",
		"case": case_name,
		"status": "passed" if ok else "failed",
		"reason": reason,
		"clip": player.current_animation if player else "",
		"events": clips,
		"hp": hp,
		"damageDealt": damage_dealt,
		"sfxConsumed": sfx_consumed,
		"vfxConsumed": vfx_consumed,
		"hitboxActive": hitbox_active,
		"hitboxActivated": saw_hitbox_active,
		"hitboxDeactivated": saw_hitbox_deactivated,
		"overlapping": saw_overlap,
		"cycle": cycle,
		"interrupted": interrupted,
		"inputStarted": input_started,
		"awaitingInput": awaiting_input,
		"audioPlaying": audio.playing if audio else false,
		"vfxEmitting": vfx.emitting if vfx else false
	}

func _publish_web_state() -> void:
	if not web_runtime:
		return
	var ready := player != null
	var payload := _receipt(false, "running")
	payload["engineReady"] = ready
	var encoded := JSON.stringify(payload)
	JavaScriptBridge.eval("window.__NYANINJA_GODOT__={schema:1,engine:'godot',major:4,state:'ready'};window.__NYANINJA_GODOT_GAMEPLAY__=" + encoded + ";", true)

func _finish(ok: bool, reason: String) -> void:
	finished = true
	var receipt := _receipt(ok, reason)
	print("GODOT_GAMEPLAY=" + JSON.stringify(receipt))
	if web_runtime:
		_publish_web_state()
		return
	get_tree().quit(0 if ok else 1)
