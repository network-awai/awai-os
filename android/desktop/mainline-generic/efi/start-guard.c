/* SPDX-License-Identifier: Apache-2.0 */
#include "start-guard.h"
#include "gbl-efi-tables.h"
#include "stop-message.h"
#include <string.h>
#include <uefi/protocols/simple_text_input_protocol.h>

bool awai_draw_stop_message(const struct awai_screen *screen)
{
    if (!screen || !screen->base || screen->width < AWAI_STOP_WIDTH || screen->height < AWAI_STOP_HEIGHT
        || screen->stride / 4 < screen->width)
        return false;
    uint32_t scale = screen->width / AWAI_STOP_WIDTH;
    if (scale > screen->height / AWAI_STOP_HEIGHT)
        scale = screen->height / AWAI_STOP_HEIGHT;
    const uint32_t left = (screen->width - scale * AWAI_STOP_WIDTH) / 2;
    const uint32_t top = (screen->height - scale * AWAI_STOP_HEIGHT) / 2;
    uint8_t *const base = (uint8_t *)(uintptr_t)screen->base;
    for (uint32_t y = 0; y < screen->height; ++y) {
        volatile uint32_t *row = (volatile uint32_t *)(void *)(base + (size_t)y * screen->stride);
        for (uint32_t x = 0; x < screen->width; ++x)
            row[x] = 0;
    }
    /* Runs of dark and light pixels in turn, row after row. */
    size_t at = 0;
    bool light = false;
    for (size_t i = 0; i < sizeof(awai_stop_runs); ++i) {
        size_t run = awai_stop_runs[i];
        if (run > (size_t)AWAI_STOP_WIDTH * AWAI_STOP_HEIGHT - at)
            return false;
        for (; light && run; --run, ++at) {
            const uint32_t x = left + (uint32_t)(at % AWAI_STOP_WIDTH) * scale;
            const uint32_t y = top + (uint32_t)(at / AWAI_STOP_WIDTH) * scale;
            for (uint32_t dy = 0; dy < scale; ++dy) {
                volatile uint32_t *row = (volatile uint32_t *)(void *)(base + (size_t)(y + dy) * screen->stride);
                for (uint32_t dx = 0; dx < scale; ++dx)
                    row[x + dx] = 0x00ffffff;
            }
        }
        at += run;
        light = !light;
    }
    return true;
}

#if defined(__x86_64__) && !defined(_WIN32)
/* The firmware's calling convention is not this host's. */
bool awai_efi_start_guard(const EfiSystemTable *system, GblEfiBootControlProtocol *boot)
{
    (void)system;
    (void)boot;
    return true;
}
void awai_efi_stop_start(const EfiSystemTable *system, GblEfiBootControlProtocol *boot, const struct awai_screen *screen)
{
    (void)system;
    (void)boot;
    (void)screen;
}
#else
static const EfiGuid record_guid = {
    0x41574149, 0x5c1f, 0x4d52, {0x9b, 0x0e, 0x73, 0x35, 0x48, 0x53, 0x00, 0x02},
};
static const EfiChar16 record_name[] = u"AwaiQuickStarts";

static void say(const EfiSystemTable *system, EfiChar16 *text)
{
    if (system->con_out && system->con_out->output_string)
        system->con_out->output_string(system->con_out, text);
}

static bool write_record(const EfiSystemTable *system, const struct awai_start_record *record)
{
    return system->runtime_services->set_variable
        && system->runtime_services->set_variable(record_name, &record_guid, 0x3 /* NON_VOLATILE | BOOTSERVICE_ACCESS */,
                                                  record ? sizeof(*record) : 0, record) == EFI_STATUS_SUCCESS;
}

static uint64_t clock_now(const EfiSystemTable *system)
{
    EfiTime t = {0};
    if (!system->runtime_services->get_time
        || system->runtime_services->get_time(&t, NULL) != EFI_STATUS_SUCCESS)
        return 0;
    return awai_clock_seconds(t.year, t.month, t.day, t.hour, t.minute, t.second);
}

bool awai_efi_start_guard(const EfiSystemTable *system, GblEfiBootControlProtocol *boot)
{
    struct awai_slot_state slots;
    if (!system || !system->runtime_services || !system->runtime_services->get_variable
        || !awai_efi_read_slots(boot, &slots))
        return true; /* the start itself reports what is wrong with the slots */

    struct awai_start_record before = {0}, after;
    size_t size = sizeof(before);
    uint32_t attributes = 0;
    const bool known = system->runtime_services->get_variable(record_name, &record_guid, &attributes, &size, &before)
            == EFI_STATUS_SUCCESS
        && size == sizeof(before) && attributes == 0x3;
    enum awai_start_action action = awai_start_decide(known ? &before : NULL, clock_now(system), &slots, &after);

    EfiChar16 line[] = u"AWAI_EFI_QUICK_RESTARTS=0\r\n";
    line[24] = u"0123456789"[after.quick > 9 ? 9 : after.quick];
    say(system, line);
    if (action == AWAI_START_STOP)
        return false;
    /* Written before the slot changes: a power cut in between costs the other slot its start, but cannot make the two
     * slots take turns for ever. */
    if (!write_record(system, &after)) {
        say(system, u"AWAI_EFI_QUICK_RESTARTS_RECORD=FAILED\r\n");
        return true;
    }
    if (action == AWAI_START_OTHER_SLOT) {
        if (boot->set_active_slot(boot, (uint8_t)(slots.active ^ 1)) != EFI_STATUS_SUCCESS) {
            say(system, u"AWAI_EFI_OTHER_SLOT=REFUSED\r\n");
            return false;
        }
        say(system, u"AWAI_EFI_OTHER_SLOT=TRIED\r\n");
    }
    return true;
}

void awai_efi_stop_start(const EfiSystemTable *system, GblEfiBootControlProtocol *boot, const struct awai_screen *screen)
{
    if (!system || !system->runtime_services || !system->boot_services)
        return;
    /* The slot that worked for longest is the one to try again, also after the power was switched off here. */
    struct awai_start_record record = {0};
    struct awai_slot_state slots;
    size_t size = sizeof(record);
    const bool known = system->runtime_services->get_variable
        && system->runtime_services->get_variable(record_name, &record_guid, NULL, &size, &record) == EFI_STATUS_SUCCESS
        && size == sizeof(record) && record.version == AWAI_START_RECORD_VERSION && record.first_slot < 2;
    if (awai_efi_read_slots(boot, &slots)) {
        const unsigned first = known && record.other_tried ? record.first_slot : slots.active;
        if (slots.slot[first].bootable && (first != slots.active || !slots.slot[first].successful))
            boot->set_active_slot(boot, (uint8_t)first);
    }
    write_record(system, NULL);

    if (system->boot_services->set_watchdog_timer)
        system->boot_services->set_watchdog_timer(0, 0, 0, NULL);
    if (system->con_out && system->con_out->clear_screen)
        system->con_out->clear_screen(system->con_out);
    say(system, u"AWAI_EFI_STOPPED=QUICK_RESTARTS\r\n\r\n");
    say(system, u"Awai OS could not start.\r\n\r\n");
    say(system, u"It restarted again and again shortly after starting, so it was stopped.\r\n");
    say(system, u"The system on this PC may be damaged. Your files have not been erased.\r\n\r\n");
    say(system, u"Press Enter to start again.\r\n");
    say(system, u"If this screen comes back, Awai OS has to be installed again. That erases the files on this PC.\r\n");
    if (screen)
        awai_draw_stop_message(screen);

    EfiSimpleTextInputProtocol *keys = system->con_in;
    if (keys && keys->reset)
        keys->reset(keys, false);
    for (;;) {
        EfiInputKey key = {0};
        if (keys && keys->read_key_stroke && keys->read_key_stroke(keys, &key) == EFI_STATUS_SUCCESS
            && key.unicode_char == u'\r')
            break;
        system->boot_services->stall(50000);
    }
    say(system, u"AWAI_EFI_STOPPED=TRY_AGAIN\r\n");
    system->runtime_services->reset_system(EFI_RESET_TYPE_COLD, EFI_STATUS_SUCCESS, 0, NULL);
}
#endif
