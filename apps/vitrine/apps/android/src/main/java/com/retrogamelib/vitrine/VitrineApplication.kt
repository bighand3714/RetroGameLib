package com.retrogamelib.vitrine

import android.app.Application

class VitrineApplication : Application() {
    lateinit var container: AppContainer
        private set

    override fun onCreate() {
        super.onCreate()
        container = AppContainer(this)
    }
}
